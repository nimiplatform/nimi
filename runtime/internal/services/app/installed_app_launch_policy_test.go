package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry/registrytest"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	_ "modernc.org/sqlite"
)

type serviceLaunchPolicyTransport struct {
	mu              sync.Mutex
	appID           string
	revision        string
	revSeq          uint64
	documents       map[string][]byte
	assetURL        string
	asset           []byte
	offline         bool
	blocked         bool
	killSwitchRev   uint64
	currentCalls    atomic.Int32
	beforeRoundTrip func(request *http.Request) (*http.Response, error, bool)
}

func (tr *serviceLaunchPolicyTransport) setOffline(offline bool) {
	tr.mu.Lock()
	tr.offline = offline
	tr.mu.Unlock()
}

func (tr *serviceLaunchPolicyTransport) setBlocked(blocked bool) {
	tr.mu.Lock()
	tr.blocked = blocked
	tr.killSwitchRev++
	tr.revSeq++
	tr.revision = fmt.Sprintf("%040x", 0x2000+tr.revSeq)
	tr.mu.Unlock()
}

func (tr *serviceLaunchPolicyTransport) setBeforeRoundTrip(fn func(request *http.Request) (*http.Response, error, bool)) {
	tr.mu.Lock()
	tr.beforeRoundTrip = fn
	tr.mu.Unlock()
}

func (tr *serviceLaunchPolicyTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	tr.mu.Lock()
	hook := tr.beforeRoundTrip
	tr.mu.Unlock()
	if hook != nil {
		if resp, err, handled := hook(request); handled {
			return resp, err
		}
	}
	tr.mu.Lock()
	offline := tr.offline
	blocked := tr.blocked
	killSwitchRev := tr.killSwitchRev
	revision := tr.revision
	documents := tr.documents
	assetURL := tr.assetURL
	asset := tr.asset
	appID := tr.appID
	tr.mu.Unlock()
	if request.URL.String() == registrytest.Current {
		tr.currentCalls.Add(1)
	}
	if offline {
		return nil, errors.New("simulated registry unreachable")
	}
	if request.URL.Host == "registry.nimi.ai" {
		raw := documents["index.json"]
		if killSwitchRev > 0 {
			var index map[string]any
			if err := json.Unmarshal(raw, &index); err != nil {
				return nil, err
			}
			apps := index["apps"].(map[string]any)
			row := apps[appID].(map[string]any)
			var reason any
			if blocked {
				reason = "security-review-revoked"
			}
			row["kill_switch"] = map[string]any{"active": blocked, "reason": reason, "revision": killSwitchRev}
			raw, _ = json.Marshal(index)
		}
		return registrytest.Serve(request, revision, documents, raw)
	}
	if request.URL.String() == assetURL {
		return &http.Response{
			StatusCode: http.StatusOK, Status: http.StatusText(http.StatusOK), Header: make(http.Header),
			Body: io.NopCloser(bytes.NewReader(asset)), ContentLength: int64(len(asset)), Request: request,
		}, nil
	}
	return &http.Response{StatusCode: http.StatusNotFound, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(nil)), Request: request}, nil
}

func servicePolicyTestAppInfoJSON(t *testing.T, appID, version string) []byte {
	t.Helper()
	icon := image.NewNRGBA(image.Rect(0, 0, 128, 128))
	icon.Set(64, 64, color.NRGBA{R: 35, G: 165, B: 220, A: 255})
	var iconBuf bytes.Buffer
	if err := png.Encode(&iconBuf, icon); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(nimiapppackage.AppInfo{
		Format: "nimi.app-info/v1", AppID: appID, Version: version, TargetID: nimiapppackage.ManagedWebTargetID,
		DisplayName: "Policy App", Summary: "Installed app launch policy test App.",
		Icon:           nimiapppackage.AppInfoIcon{MediaType: "image/png", DataBase64: base64.StdEncoding.EncodeToString(iconBuf.Bytes())},
		ReadmeMarkdown: "Launch policy test.", ReleaseNotesMarkdown: "Release " + version,
		License:  nimiapppackage.AppInfoLicense{Identifier: "MIT", Text: "MIT\n"},
		Carriers: []string{"managed-web"}, SurfaceTone: "auto", AccessMode: "auth-required", AISlots: []nimiapppackage.DeclaredAISlot{},
		AppAccess: []string{"runtime.consume"}, CapabilityContractRefs: []string{},
		StoragePolicy: nimiapppackage.AppInfoStoragePolicy{Kind: "nimi-mediated-default"},
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func buildServicePolicyTestPackage(t *testing.T, appID, version string) []byte {
	t.Helper()
	appInfoBytes := servicePolicyTestAppInfoJSON(t, appID, version)
	manifestBytes, err := json.Marshal(map[string]any{
		"format": "nimi.app-package/v2", "app_id": appID, "version": version,
		"target_id": nimiapppackage.ManagedWebTargetID, "os": "any", "arch": "any", "runtime_entry": nimiapppackage.ManagedWebRuntimeEntry,
		"native_trust":      map[string]any{"posture": "nimi-managed-carrier", "certificate_subject": nil},
		"execution_profile": map[string]any{"launch_mode": nimiapppackage.ManagedWebExecutionProfileRef},
	})
	if err != nil {
		t.Fatal(err)
	}
	type entry struct {
		name string
		data []byte
	}
	entries := []entry{
		{"LICENSE", []byte("MIT\n")},
		{"app-info.json", appInfoBytes},
		{"manifest.json", manifestBytes},
		{"nimi.app.yaml", []byte("schema_version: 2\napp_id: " + appID + "\nversion: " + version + "\ndisplay_name: Policy App\ncarriers:\n  - managed-web\nsurface_tone: auto\naccess_mode: auth-required\nai_slots: []\ncapability_contract_refs: []\nstorage_policy: { kind: nimi-mediated-default }\napp_access:\n  - runtime.consume\n")},
		{"payload/assets/app.js", []byte("console.log('policy-app');\n")},
		{nimiapppackage.ManagedWebRuntimeEntry, []byte("<!doctype html><html><body>policy-app</body></html>")},
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].name < entries[j].name })
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for _, e := range entries {
		h := &zip.FileHeader{
			Name: e.name, Method: zip.Store, Flags: 0x0800,
			CreatorVersion: 0x0314, ReaderVersion: 20, CRC32: crc32.ChecksumIEEE(e.data),
			CompressedSize: uint32(len(e.data)), UncompressedSize: uint32(len(e.data)),
			CompressedSize64: uint64(len(e.data)), UncompressedSize64: uint64(len(e.data)),
			ExternalAttrs: (0o100644) << 16,
		}
		w, err := zw.CreateRaw(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(e.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func buildServicePolicyRegistryDocs(t *testing.T, appID, version string, pkgBytes []byte, assetName, assetURL, repo string) map[string][]byte {
	t.Helper()
	mustJSON := func(v any) []byte {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	pkgSHA := sha256.Sum256(pkgBytes)
	pkgSHAHex := hex.EncodeToString(pkgSHA[:])
	descriptorID := appID + "@" + version
	descriptorPath := "descriptors/" + appID + "/" + version + ".json"
	tag := "v" + version
	sourceCommit := strings.Repeat("c", 40)

	infoRaw := servicePolicyTestAppInfoJSON(t, appID, version)
	infoSHA := sha256.Sum256(infoRaw)
	infoName := appID + "-" + version + "-" + publicappregistry.ManagedWebTargetID + ".app-info.json"

	descriptor := map[string]any{
		"schema_version":       1,
		"descriptor_id":        descriptorID,
		"publisher_submission": map[string]any{"pull_number": 7, "path": "submissions/publisher/" + appID + "/" + version + ".json", "head_sha": sourceCommit},
		"admission": map[string]any{
			"ordinary_release_proof": true, "trust_tier": "community", "build_assurance": "developer-attested",
			"dependency_assurance": map[string]any{"lockfile_reviewed": true, "sbom_ref": nil},
			"review":               map[string]any{"decision": "approved", "adjudicator_login": "maintainer", "adjudicator_actor_id": 42, "reason_code": "approved-review", "decided_at": "2026-09-04T00:00:00Z"},
		},
		"candidate": map[string]any{
			"app_id": appID, "display_name": "Policy App", "version": version,
			"publisher":  map[string]any{"github_namespace": "publisher", "namespace_kind": "organization", "assurance": "pseudonymous", "verified_domain_ref": nil, "kyc_ref": nil},
			"source":     map[string]any{"repository": repo, "license": map[string]any{"spdx_expression": "MIT", "files": []any{map[string]any{"path": "LICENSE", "sha256": strings.Repeat("1", 64)}}}},
			"release":    map[string]any{"tag": tag, "tag_protection_ref": "https://api.github.com/repos/publisher/policy-app/rulesets/1", "commit_sha": sourceCommit, "release_id": 21, "release_url": repo + "/releases/tag/" + tag, "release_notes_url": repo + "/releases/tag/" + tag, "immutable": true, "prerelease": false},
			"aggregate":  map[string]any{"asset_id": 100, "asset_name": "candidate.json", "asset_url": repo + "/releases/download/" + tag + "/candidate.json", "size": 10, "sha256": strings.Repeat("2", 64)},
			"package":    map[string]any{"kind": "nimiapp", "runtime_kind": "managed-web", "registration_mode": "app-managed", "sandbox_ref": publicappregistry.ManagedWebExecutionProfileRef},
			"app_access": []string{"runtime.consume"}, "capability_contract_refs": []string{},
			"storage_policy": map[string]any{"kind": "nimi-mediated-default", "os_storage_disclosure": nil},
			"update_channel": "stable", "rollback_marker": "none",
			"support": map[string]any{"diagnostics_bundle_fields": []string{}, "redaction_rules": []string{}, "issue_categories": []string{}, "escalation_url": repo + "/issues", "kill_switch_visibility": "visible", "recovery_instructions": "Reinstall."},
			"targets": []any{map[string]any{
				"target_id": publicappregistry.ManagedWebTargetID, "os": "any", "arch": "any", "asset_id": 101,
				"app_info":   map[string]any{"asset_id": 102, "asset_name": infoName, "asset_url": repo + "/releases/download/" + tag + "/" + infoName, "size": len(infoRaw), "sha256": hex.EncodeToString(infoSHA[:])},
				"asset_name": assetName, "asset_url": assetURL, "size": len(pkgBytes), "sha256": pkgSHAHex,
				"runtime_entry": publicappregistry.ManagedWebRuntimeEntry, "provenance_attestation_refs": []string{"https://api.github.com/repos/publisher/policy-app/attestations/sha256:" + pkgSHAHex},
				"execution_profile_ref": publicappregistry.ManagedWebExecutionProfileRef,
				"native_trust":          map[string]any{"signing_subject": nil, "observed_subject": nil, "entitlements_ref": nil, "windows_code_signing": "not-applicable", "macos_notarization": "not-applicable", "macos_developer_id_subject": nil},
			}},
		},
	}
	index := map[string]any{
		"schema_version": 1,
		"apps": map[string]any{appID: map[string]any{
			"display_name": "Policy App", "visibility": "public", "admission_status": "approved",
			"kill_switch":                       map[string]any{"active": false, "reason": nil, "revision": 0},
			"latest_admitted_release_by_target": map[string]any{publicappregistry.ManagedWebTargetID: map[string]any{"descriptor_id": descriptorID, "path": descriptorPath}},
		}},
	}
	schema := func(id string) []byte {
		return mustJSON(map[string]any{"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": id, "type": "object"})
	}
	return map[string][]byte{
		"schema/common.schema.json":              schema("https://registry.nimi.ai/schema/common.schema.json"),
		"schema/index.schema.json":               schema("https://registry.nimi.ai/schema/index.schema.json"),
		"schema/approved-descriptor.schema.json": schema("https://registry.nimi.ai/schema/approved-descriptor.schema.json"),
		"index.json":                             mustJSON(index),
		descriptorPath:                           mustJSON(descriptor),
	}
}

type installedTestProcess struct {
	*localAppSessionTestLiveness
	exited bool
}

func (p *installedTestProcess) ProcessExited() bool { return p.exited }

type reexecutedTestProcess struct {
	*installedTestProcess
	done chan struct{}
}

func (p *reexecutedTestProcess) ProcessObservationDone() <-chan struct{} { return p.done }

func TestInstalledRunExecWaitsForExitBeforeEndAndUninstall(t *testing.T) {
	ctx, owner := runAccessDesktop(t, 0x71)
	id := localAppSessionTestIdentifier(0x72)
	process := &reexecutedTestProcess{
		installedTestProcess: &installedTestProcess{localAppSessionTestLiveness: &localAppSessionTestLiveness{revoked: make(chan struct{})}},
		done:                 make(chan struct{}),
	}
	lease := &installedAppLaunch{id: id, owner: owner, bound: true, liveness: process, stopped: make(chan struct{})}
	lease.policy.RegistrationHandle = "selected"
	svc := &Service{appInstallCoordinator: &nimiappinstall.Coordinator{}, installedLaunches: map[protectedlocal.Identifier]*installedAppLaunch{id: lease}}
	if err := owner.BindRevocationHook(id, func() { svc.revokeInstalledLaunch(id) }); err != nil {
		t.Fatal(err)
	}
	checkUninstall := func(handle string, want runtimev1.ReasonCode) {
		t.Helper()
		// No actual removal is reserved. Reaching the coordinator returns uninstall failed.
		_, err := svc.CompleteAppPackageUninstall(ctx, &runtimev1.CompleteAppPackageUninstallRequest{
			LaunchSelector: []byte(handle), JobId: []byte("absent"),
		})
		if got, _ := grpcerr.ExtractReasonCode(err); got != want {
			t.Errorf("uninstall: got %v, want %v", got, want)
		}
	}
	checkUninstall("other", runtimev1.ReasonCode_APP_PACKAGE_UNINSTALL_FAILED)
	// The original image is invalidated, but the physical child is still alive.
	_ = process.Close()
	checkUninstall("selected", runtimev1.ReasonCode_APP_PACKAGE_HOST_RUNNING)
	end := &runtimev1.EndInstalledAppRunRequest{LaunchId: id[:]}
	short, cancel := context.WithTimeout(ctx, 25*time.Millisecond)
	defer cancel()
	if _, err := svc.EndInstalledAppRun(short, end); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("exec ended the lease before exit: %v", err)
	}
	process.exited = true
	close(process.done)
	checkUninstall("selected", runtimev1.ReasonCode_APP_PACKAGE_HOST_RUNNING)
	select {
	case <-lease.stopped:
		t.Fatal("physical exit without owner End granted playback")
	default:
	}
	if _, err := svc.EndInstalledAppRun(ctx, end); err != nil {
		t.Fatal(err)
	}
	select {
	case <-lease.stopped:
	default:
		t.Fatal("owner End missed the original child's exit")
	}
	checkUninstall("selected", runtimev1.ReasonCode_APP_PACKAGE_UNINSTALL_FAILED)
}

func TestInstalledRunStopRequiresExactOwnerEndAndExitEvidence(t *testing.T) {
	for _, scenario := range []string{"revocation", "foreign-owner", "missing-lease", "unbound", "owner-loss", "timeout", "duplicate-end"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, owner := runAccessDesktop(t, 0x71)
			id := localAppSessionTestIdentifier(0x72)
			process := &installedTestProcess{
				localAppSessionTestLiveness: &localAppSessionTestLiveness{revoked: make(chan struct{})},
				exited:                      scenario != "revocation",
			}
			lease := &installedAppLaunch{
				id: id, owner: owner, bound: scenario != "unbound", liveness: process, stopped: make(chan struct{}),
			}
			service := &Service{installedLaunches: map[protectedlocal.Identifier]*installedAppLaunch{id: lease}}
			if err := owner.BindRevocationHook(id, func() { service.revokeInstalledLaunch(id) }); err != nil {
				t.Fatal(err)
			}
			req := &runtimev1.EndInstalledAppRunRequest{LaunchId: id[:]}
			switch scenario {
			case "foreign-owner":
				ctx, _ = runAccessDesktop(t, 0x73)
			case "missing-lease":
				other := localAppSessionTestIdentifier(0x74)
				req.LaunchId = other[:]
			case "owner-loss":
				owner.Revoke()
				ctx, _ = runAccessDesktop(t, 0x73)
			case "timeout":
				var cancel context.CancelFunc
				ctx, cancel = context.WithDeadline(ctx, time.Unix(1, 0))
				defer cancel()
			}
			if scenario != "timeout" {
				_ = process.Close()
			}
			_, err := service.EndInstalledAppRun(ctx, req)
			if (err != nil) != (scenario == "foreign-owner" || scenario == "timeout") {
				t.Fatalf("unexpected End outcome: %v", err)
			}
			if scenario == "duplicate-end" {
				if _, err := service.EndInstalledAppRun(ctx, req); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case <-lease.stopped:
				if scenario != "duplicate-end" {
					t.Fatal("unproven stop was acknowledged")
				}
			default:
				if scenario == "duplicate-end" {
					t.Fatal("confirmed stop missing")
				}
			}
		})
	}
}

func TestInstalledAppPrepareAndBindLocalApprovalAccountPermissionsAndKillSwitch(t *testing.T) {
	_, expectedOS, expectedArch, platformErr := publicappregistry.CurrentPlatformTarget()
	if platformErr != nil {
		t.Skip("requires admitted desktop platform")
	}

	ctx := context.Background()
	appID := "publisher.policy-app"
	version := "1.0.0"
	repo := "https://github.com/publisher/policy-app"
	assetName := appID + "-" + version + "-" + publicappregistry.ManagedWebTargetID + ".nimiapp"
	assetURL := repo + "/releases/download/v" + version + "/" + assetName
	pkgBytes := buildServicePolicyTestPackage(t, appID, version)
	docs := buildServicePolicyRegistryDocs(t, appID, version, pkgBytes, assetName, assetURL, repo)

	transport := &serviceLaunchPolicyTransport{
		appID:     appID,
		revision:  strings.Repeat("a", 40),
		documents: docs,
		assetURL:  assetURL,
		asset:     pkgBytes,
	}
	prevTransport := http.DefaultTransport
	http.DefaultTransport = transport
	// Restore DefaultTransport AFTER coordinator closes (t.Cleanup runs LIFO).
	t.Cleanup(func() { http.DefaultTransport = prevTransport })

	var clockMu sync.Mutex
	currentTime := time.Date(2026, 11, 27, 8, 0, 0, 0, time.UTC)
	now := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return currentTime
	}
	advance := func(d time.Duration) {
		clockMu.Lock()
		currentTime = currentTime.Add(d)
		clockMu.Unlock()
	}

	dataRoot := t.TempDir()
	identity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, dbPath, identity, localappkernel.Options{
		HostInstallID: "service-policy-host",
		DataRoot:      dataRoot,
		Now:           now,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })

	registryClient := publicappregistry.NewSignedClient(registrytest.PublicKey())
	coordinator, err := nimiappinstall.NewCoordinator(registryClient, kernel, slog.New(slog.NewTextHandler(io.Discard, nil)), auditlog.New(64))
	if err != nil {
		t.Fatal(err)
	}
	coordinator.SetClock(now)
	carrier := protectedlocal.ManagedWebCarrier{
		ExecutablePath:   filepath.Join(dataRoot, "Product", "0.3.0", "NimiAppHost"),
		ExecutableDigest: localAppSessionTestIdentifier(0x47),
	}
	coordinator.SetManagedWebCarrierResolver(protectedlocal.ManagedWebCarrierResolverFunc(func(context.Context) (protectedlocal.ManagedWebCarrier, error) {
		return carrier, nil
	}))
	t.Cleanup(func() { _ = coordinator.Close() })

	snapshot, err := registryClient.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := snapshot.Resolve(ctx, appID, publicappregistry.ManagedWebTargetID, expectedOS, expectedArch)
	if err != nil {
		t.Fatal(err)
	}
	installed, err := coordinator.Install(ctx, resolved.Selector)
	if err != nil {
		t.Fatalf("install verified app: %v", err)
	}
	handle := installed.Registration.RegistrationHandle

	boot := localAppSessionTestIdentifier(0x41)
	launchRegistry, err := protectedlocal.NewLocalAppLaunchRegistry(boot)
	if err != nil {
		t.Fatal(err)
	}
	desktopClient := protectedlocal.ProcessTuple{
		OS: protectedlocal.OSWindows, PID: 5101, CreationMarker: "desktop-start",
		OSLoginSession: "interactive-login", SecurityPrincipal: "S-1-5-21-100-200-300-1001",
		CanonicalExecutableIdentity: "desktop-exe", ExecutableDigest: localAppSessionTestIdentifier(0x42),
		ExecutableTrustSetID: "desktop-release",
	}
	runtimeServer := protectedlocal.ProcessTuple{
		OS: protectedlocal.OSWindows, PID: 5102, CreationMarker: "runtime-start",
		OSLoginSession: "service-login", SecurityPrincipal: "runtime-service",
		CanonicalExecutableIdentity: "runtime-exe", ExecutableDigest: localAppSessionTestIdentifier(0x43),
		ExecutableTrustSetID: "runtime-release",
	}
	desktopConn, err := protectedlocal.EstablishDesktopConnection(ctx, builtInDesktopVerifier{peers: protectedlocal.VerifiedDesktopPeers{
		Client: desktopClient, Server: runtimeServer, ClientLiveness: &localAppSessionTestLiveness{revoked: make(chan struct{})},
		RuntimeBootEpoch: boot, EndpointInstanceID: localAppSessionTestIdentifier(0x44), TranscriptNonce: localAppSessionTestIdentifier(0x45),
	}}, bytes.NewReader(bytes.Repeat([]byte{0x46}, 64)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(desktopConn.Revoke)
	desktopCtx := protectedlocal.ContextWithDesktopConnection(ctx, desktopConn)

	account := newLocalAppSessionTestAccount("account-1", "realm-1")
	service := New(nil,
		WithClock(now),
		WithLocalAppKernel(kernel),
		WithApprovedAppCatalogProvider(registryClient),
		WithAppInstallCoordinator(coordinator),
		WithRuntimeAccountProjectionProvider(account),
		WithLocalDevelopmentAuthority(nil, launchRegistry, nil, nil),
	)
	t.Cleanup(service.Close)
	// The list RPC is scoped and non-actionable. Only exact resolution
	// supplies the selector and issuer-reviewed disclosure.
	page, err := service.ListApprovedAppCatalogTargets(desktopCtx, &runtimev1.ListApprovedAppCatalogTargetsRequest{AppIds: []string{appID}, ForceRefresh: true})
	if err != nil || page.HostTarget == "" || len(page.Targets) != 1 || len(page.Targets[0].ApprovedTargetSelector) != 0 {
		t.Fatalf("catalog summary %v, %v", page, err)
	}
	choice := &runtimev1.ResolveApprovedAppTargetRequest{AppId: appID, TargetId: resolved.Target.TargetID, Version: resolved.Version}
	full, err := service.ResolveApprovedAppTarget(desktopCtx, choice)
	if err != nil || full.Target == nil || len(full.Target.ApprovedTargetSelector) == 0 || full.Target.AdmissionTrustTier == "" {
		t.Fatalf("resolve target: %v %v", full, err)
	}
	choice.Version = "0.0.1"
	if _, err := service.ResolveApprovedAppTarget(desktopCtx, choice); status.Code(err) != codes.Aborted {
		t.Fatalf("expected stale selection, got %v", err)
	}
	inventory, err := service.ListCommittedAppReleases(desktopCtx, &runtimev1.ListCommittedAppReleasesRequest{})
	if err != nil || len(inventory.Releases) != 1 || inventory.Releases[0].AdmissionTrustTier != full.Target.AdmissionTrustTier || inventory.Releases[0].ProductOrigin != full.Target.ProductOrigin {
		t.Fatalf("installed origin: %v, %v", inventory, err)
	}
	var childLiveness *installedTestProcess
	service.installedProcessVerifier = func(_ context.Context, pid uint32, policy protectedlocal.InstalledAppProcessPolicy) (protectedlocal.ProcessTuple, protectedlocal.DesktopProcessLiveness, error) {
		childLiveness = &installedTestProcess{localAppSessionTestLiveness: &localAppSessionTestLiveness{revoked: make(chan struct{})}}
		return protectedlocal.ProcessTuple{
			OS: protectedlocal.OSWindows, PID: pid, CreationMarker: fmt.Sprintf("child-%d", pid),
			OSLoginSession: "interactive-login", SecurityPrincipal: "S-1-5-21-100-200-300-1001",
			CanonicalExecutablePath: policy.HostExecutablePath, CanonicalExecutableIdentity: policy.HostExecutablePath,
			ExecutableDigest: policy.HostExecutableDigest, ExecutableTrustSetID: "verified-package",
		}, childLiveness, nil
	}

	// 1. The exact verified target prepares and binds locally after 30 days offline.
	transport.setOffline(true)
	advance(30 * 24 * time.Hour)
	prepared, err := service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{
		LaunchSelector: []byte(handle),
	})
	if err != nil || len(prepared.GetLaunchId()) == 0 {
		t.Fatalf("offline prepare after 30 days failed: resp=%+v err=%v", prepared, err)
	}
	bound, err := service.BindLocalAppProcess(desktopCtx, &runtimev1.BindLocalAppProcessRequest{
		LaunchId: prepared.GetLaunchId(), ChildProcessId: 6001,
	})
	if err != nil || bound.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
		t.Fatalf("offline bind after 30 days failed: resp=%+v err=%v", bound, err)
	}
	// Keep the admitted decision across pipe loss, as an active display does.
	lease := service.installedLaunch(prepared.GetLaunchId())
	peer, err := launchRegistry.Promote(lease.process, &localAppSessionTestLiveness{revoked: make(chan struct{})})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := protectedlocal.EstablishLocalAppConnection(ctx, localAppSessionTestVerifier{peer: peer})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(connection.Revoke)
	appCtx := protectedlocal.ContextWithLocalAppConnection(ctx, connection)
	if _, err := service.OpenLocalAppSessionProjection(appCtx); err != nil {
		t.Fatal(err)
	}
	admitted, err := service.AuthorizeLocalAppIngress(appCtx, localappop.IngressStorageJSONRead)
	if err != nil {
		t.Fatal(err)
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(admitted)
	if !ok || decision.RunStopped == nil || decision.RunStopped != lease.stopped {
		t.Fatal("missing run-scoped stop witness")
	}
	connection.Revoke()
	select {
	case <-childLiveness.Revoked():
		t.Fatal("pipe loss closed process monitor")
	default:
	}
	childLiveness.exited = true
	_ = childLiveness.Close()
	select {
	case <-decision.RunStopped:
		t.Fatal("process exit alone acknowledged device release")
	default:
	}
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatalf("end installed run: %v", err)
	}
	select {
	case <-decision.RunStopped:
	default:
		t.Fatal("owner End of exited child did not confirm the original run")
	}

	// 2. A stored approval does not authorize a signed-out account.
	account.signOut()
	_, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	reason, _ := grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.Unauthenticated || reason != runtimev1.ReasonCode_AUTH_TOKEN_INVALID {
		t.Fatalf("signed-out prepare error = code:%s reason:%s err:%v", status.Code(err), reason, err)
	}

	// 3. Account sign-out between PrepareInstalledAppLaunch and BindLocalAppProcess blocks bind.
	account.replace("account-1", "realm-1")
	prepared, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	if err != nil {
		t.Fatalf("prepare before sign-out failed: %v", err)
	}
	account.signOut()
	_, err = service.BindLocalAppProcess(desktopCtx, &runtimev1.BindLocalAppProcessRequest{LaunchId: prepared.GetLaunchId(), ChildProcessId: 6002})
	reason, _ = grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.Unauthenticated || reason != runtimev1.ReasonCode_AUTH_TOKEN_INVALID {
		t.Fatalf("bind after sign-out error = code:%s reason:%s err:%v", status.Code(err), reason, err)
	}
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatal(err)
	}

	// 4. Account switch between Prepare and Bind blocks bind with LOCAL_APP_ACCOUNT_CHANGED.
	account.replace("account-1", "realm-1")
	prepared, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	if err != nil {
		t.Fatalf("prepare before account switch failed: %v", err)
	}
	account.replace("account-2", "realm-2")
	_, err = service.BindLocalAppProcess(desktopCtx, &runtimev1.BindLocalAppProcessRequest{LaunchId: prepared.GetLaunchId(), ChildProcessId: 6003})
	reason, _ = grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.Unauthenticated || reason != runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED {
		t.Fatalf("bind after account switch error = code:%s reason:%s err:%v", status.Code(err), reason, err)
	}
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatal(err)
	}

	// 5. Permission/declaration change between Prepare and Bind immediately takes effect and rejects bind.
	prepared, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	if err != nil {
		t.Fatalf("prepare before permission change failed: %v", err)
	}
	updatedReg, err := kernel.Registrations().RegisterInstalled(ctx, localappkernel.RegisterInstalledInput{
		ExistingRegistrationHandle: handle,
		AppID:                      installed.Registration.AppID,
		DisplayName:                installed.Registration.DisplayName,
		SourceRef:                  installed.Registration.SourceRef,
		ProjectRoot:                installed.Registration.ProjectRoot,
		ManifestPath:               installed.Registration.ManifestPath,
		RawDeclaration:             []string{"runtime.consume", "storage.local"},
		SourceClass:                localappkernel.SourceClassVerified,
		ImmutableLineageID:         installed.Registration.ImmutableLineageID,
		ProvenanceAttestationRefs:  installed.Registration.ProvenanceAttestationRefs,
		ProvenanceRevision:         installed.Registration.ProvenanceRevision,
		ExecutionProfileRef:        installed.Registration.ExecutionProfileRef,
		HostExecutableDigest:       installed.Registration.HostExecutableDigest,
		PayloadRootDigest:          installed.Registration.PayloadRootDigest,
	})
	if err != nil || updatedReg.DeclarationGeneration <= installed.Registration.DeclarationGeneration {
		t.Fatalf("update declaration generation: reg=%+v err=%v", updatedReg, err)
	}
	if _, err := service.BindLocalAppProcess(desktopCtx, &runtimev1.BindLocalAppProcessRequest{LaunchId: prepared.GetLaunchId(), ChildProcessId: 6004}); err == nil {
		t.Fatal("bind succeeded despite permission/declaration change between prepare and bind")
	}
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatal(err)
	}
	// Restore original declaration to match launch config for remaining checks.
	if _, err := kernel.Registrations().RegisterInstalled(ctx, localappkernel.RegisterInstalledInput{
		ExistingRegistrationHandle: handle,
		AppID:                      installed.Registration.AppID,
		DisplayName:                installed.Registration.DisplayName,
		SourceRef:                  installed.Registration.SourceRef,
		ProjectRoot:                installed.Registration.ProjectRoot,
		ManifestPath:               installed.Registration.ManifestPath,
		RawDeclaration:             installed.Registration.RawDeclaration,
		SourceClass:                localappkernel.SourceClassVerified,
		ImmutableLineageID:         installed.Registration.ImmutableLineageID,
		ProvenanceAttestationRefs:  installed.Registration.ProvenanceAttestationRefs,
		ProvenanceRevision:         installed.Registration.ProvenanceRevision,
		ExecutionProfileRef:        installed.Registration.ExecutionProfileRef,
		HostExecutableDigest:       installed.Registration.HostExecutableDigest,
		PayloadRootDigest:          installed.Registration.PayloadRootDigest,
	}); err != nil {
		t.Fatal(err)
	}

	// 6. Stalled Registry (5s stall): Prepare + Bind BOTH complete in <50ms with valid local approval,
	// and background revocation refresh is deduped to 1 call across Prepare + Bind.
	transport.setOffline(false)
	advance(time.Hour)
	stallEntered := make(chan struct{}, 1)
	releaseStall := make(chan struct{})
	var stallCalls atomic.Int32
	transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
		if request.URL.String() == registrytest.Current {
			stallCalls.Add(1)
			select {
			case stallEntered <- struct{}{}:
			default:
			}
			select {
			case <-releaseStall:
			case <-time.After(5 * time.Second):
			case <-request.Context().Done():
				return nil, request.Context().Err(), true
			}
		}
		return nil, nil, false
	})

	startLaunch := time.Now()
	prepared, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	if err != nil {
		t.Fatalf("local-first prepare under 5s stall failed: %v", err)
	}
	bound, err = service.BindLocalAppProcess(desktopCtx, &runtimev1.BindLocalAppProcessRequest{LaunchId: prepared.GetLaunchId(), ChildProcessId: 6005})
	if err != nil || bound.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
		t.Fatalf("local-first bind under 5s stall failed: resp=%+v err=%v", bound, err)
	}
	if elapsed := time.Since(startLaunch); elapsed >= 50*time.Millisecond {
		t.Fatalf("Prepare+Bind blocked for %v under 5s Registry stall, want <50ms", elapsed)
	}
	select {
	case <-stallEntered:
	case <-time.After(time.Second):
		t.Fatal("background policy refresh did not start during stalled Prepare+Bind")
	}
	close(releaseStall)
	transport.setBeforeRoundTrip(nil)
	// Poll briefly until background refresh finishes and verify only 1 fetch was issued.
	deadline := time.Now().Add(5 * time.Second)
	for {
		rec, getErr := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, resolved.Selector.DescriptorID(), resolved.Selector.TargetID())
		if getErr == nil && rec.VerifiedAt.Equal(now()) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for background refresh to persist updated VerifiedAt (last rec=%+v err=%v)", rec, getErr)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got := stallCalls.Load(); got != 1 {
		t.Fatalf("background refresh calls across Prepare+Bind = %d, want 1", got)
	}

	// 7. Known kill-switch observed via live catalog fetch immediately blocks subsequent offline launch.
	transport.setBlocked(true)
	if _, err := service.ListApprovedAppCatalogTargets(ctx, &runtimev1.ListApprovedAppCatalogTargetsRequest{ForceRefresh: true}); err != nil {
		t.Fatalf("live catalog fetch with kill-switch failed: %v", err)
	}
	if _, err := service.GetAppPackageInfo(desktopCtx, &runtimev1.GetAppPackageInfoRequest{ApprovedTargetSelector: full.Target.ApprovedTargetSelector}); err == nil {
		t.Fatal("confirmed policy refusal missing from approved-info response")
	} else if rc, _ := grpcerr.ExtractReasonCode(err); rc != runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED {
		t.Fatalf("approved info masked confirmed refusal: %v", err)
	}
	// The process was already bound when the denial arrived. It must stay
	// alive, but its first session must not receive new Runtime grants.
	lease = service.installedLaunch(prepared.GetLaunchId())
	peer, err = launchRegistry.Promote(lease.process, &localAppSessionTestLiveness{revoked: make(chan struct{})})
	if err != nil {
		t.Fatal(err)
	}
	late, err := protectedlocal.EstablishLocalAppConnection(ctx, localAppSessionTestVerifier{peer: peer})
	if err != nil {
		t.Fatal(err)
	}
	defer late.Revoke()
	if _, err := service.OpenLocalAppSessionProjection(protectedlocal.ContextWithLocalAppConnection(ctx, late)); err == nil {
		t.Fatal("session received a new grant after a catalog denial")
	}
	if _, bound := late.Session(); bound {
		t.Fatal("blocked session was bound")
	}
	late.Revoke()
	_ = childLiveness.Close()
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatal(err)
	}
	transport.setOffline(true)
	inventory, err = service.ListCommittedAppReleases(desktopCtx, &runtimev1.ListCommittedAppReleasesRequest{})
	if err != nil || len(inventory.Releases) != 1 || inventory.Releases[0].GetPolicyDenial().GetReasonCode() != runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED {
		t.Fatalf("offline inventory lost confirmed denial: %+v %v", inventory, err)
	}
	advance(time.Hour)
	_, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	reason, _ = grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.FailedPrecondition || reason != runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED {
		t.Fatalf("offline prepare after catalog-observed kill-switch = code:%s reason:%s err:%v", status.Code(err), reason, err)
	}

	// 8. Lift kill-switch with incremented revision, then verify deny persistence failures
	// stay fail-closed for both PrepareInstalledAppLaunch and BindLocalAppProcess.
	transport.setOffline(false)
	transport.setBlocked(false)
	advance(time.Hour)
	if _, err = service.ListApprovedAppCatalogTargets(ctx, &runtimev1.ListApprovedAppCatalogTargetsRequest{ForceRefresh: true}); err != nil {
		t.Fatal(err)
	}
	inventory, err = service.ListCommittedAppReleases(desktopCtx, &runtimev1.ListCommittedAppReleasesRequest{})
	if err != nil || len(inventory.Releases) != 1 || inventory.Releases[0].PolicyDenial != nil {
		t.Fatalf("reviewed lift not applied to installed App: %+v %v", inventory, err)
	}
	prepared, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	if err != nil {
		t.Fatalf("prepare after lift failed: %v", err)
	}
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatal(err)
	}

	rawDB, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rawDB.Close() }()
	if _, err := rawDB.ExecContext(ctx, `CREATE TRIGGER test_fail_policy_update BEFORE UPDATE ON verified_app_policy_verification BEGIN SELECT RAISE(ABORT, 'disk full'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := rawDB.ExecContext(ctx, `CREATE TRIGGER test_fail_policy_delete BEFORE DELETE ON verified_app_policy_verification BEGIN SELECT RAISE(ABORT, 'disk full'); END`); err != nil {
		t.Fatal(err)
	}

	transport.setBlocked(true)
	if _, err := service.ListApprovedAppCatalogTargets(ctx, &runtimev1.ListApprovedAppCatalogTargetsRequest{ForceRefresh: true}); err != nil {
		t.Fatalf("catalog refresh with kill-switch failed: %v", err)
	}

	// Going offline while SQLite STILL holds the stale allow MUST still block PrepareInstalledAppLaunch.
	transport.setOffline(true)
	advance(time.Minute)
	_, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	reason, _ = grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.FailedPrecondition || reason != runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED {
		t.Fatalf("offline prepare after failed catalog deny persistence = code:%s reason:%s err:%v", status.Code(err), reason, err)
	}

	// Drop triggers so SQLite recovers, lift -> prepare -> catalog deny (with DB write failure) -> offline bind blocked.
	if _, err := rawDB.ExecContext(ctx, `DROP TRIGGER test_fail_policy_update; DROP TRIGGER test_fail_policy_delete;`); err != nil {
		t.Fatal(err)
	}
	transport.setOffline(false)
	transport.setBlocked(false)
	advance(time.Minute)
	prepared, err = service.PrepareInstalledAppLaunch(desktopCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
	if err != nil {
		t.Fatalf("prepare before bind deny test failed: %v", err)
	}
	if _, err := rawDB.ExecContext(ctx, `CREATE TRIGGER test_fail_policy_update BEFORE UPDATE ON verified_app_policy_verification BEGIN SELECT RAISE(ABORT, 'disk full'); END; CREATE TRIGGER test_fail_policy_delete BEFORE DELETE ON verified_app_policy_verification BEGIN SELECT RAISE(ABORT, 'disk full'); END;`); err != nil {
		t.Fatal(err)
	}
	transport.setBlocked(true)
	if _, err := service.ListApprovedAppCatalogTargets(ctx, &runtimev1.ListApprovedAppCatalogTargetsRequest{ForceRefresh: true}); err != nil {
		t.Fatalf("catalog refresh before bind failed: %v", err)
	}
	transport.setOffline(true)
	_, err = service.BindLocalAppProcess(desktopCtx, &runtimev1.BindLocalAppProcessRequest{
		LaunchId: prepared.GetLaunchId(), ChildProcessId: 6006,
	})
	reason, _ = grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.FailedPrecondition || reason != runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED {
		t.Fatalf("offline bind after failed deny persistence = code:%s reason:%s err:%v", status.Code(err), reason, err)
	}
	_, _ = rawDB.ExecContext(ctx, `DROP TRIGGER test_fail_policy_update; DROP TRIGGER test_fail_policy_delete;`)
	if _, err := service.EndInstalledAppRun(desktopCtx, &runtimev1.EndInstalledAppRunRequest{LaunchId: prepared.GetLaunchId()}); err != nil {
		t.Fatal(err)
	}

	// 9. Explicit parent cancellation during synchronous online revalidation (when local state is blocked)
	// MUST still fail closed with codes.Canceled.
	transport.setOffline(false)
	enteredCh := make(chan struct{}, 1)
	transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
		select {
		case enteredCh <- struct{}{}:
		default:
		}
		<-request.Context().Done()
		return nil, request.Context().Err(), true
	})
	defer transport.setBeforeRoundTrip(nil)

	cancelCtx, cancelParent := context.WithTimeout(desktopCtx, 2*time.Second)
	defer cancelParent()
	cancelErrCh := make(chan error, 1)
	go func() {
		_, callErr := service.PrepareInstalledAppLaunch(cancelCtx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(handle)})
		cancelErrCh <- callErr
	}()
	select {
	case <-enteredCh:
	case <-time.After(time.Second):
		t.Fatal("stalled Registry probe did not start for cancellation check")
	}
	cancelParent()
	if cancelErr := <-cancelErrCh; status.Code(cancelErr) != codes.Canceled {
		t.Fatalf("explicit parent cancellation under stalled Registry = %v, want Canceled", cancelErr)
	}
}
