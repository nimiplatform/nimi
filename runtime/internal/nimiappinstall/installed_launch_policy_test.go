package nimiappinstall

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
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
	_ "modernc.org/sqlite"
)

const (
	policyTestAppID   = "publisher.policy-app"
	policyTestVersion = "1.2.3"
	policyTestRepo    = "https://github.com/publisher/policy-app"
)

type controllableTestClock struct {
	mu  sync.Mutex
	now time.Time
}

func newControllableTestClock(start time.Time) *controllableTestClock {
	return &controllableTestClock{now: start.UTC()}
}

func (c *controllableTestClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *controllableTestClock) Advance(delta time.Duration) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(delta)
	return c.now
}

func (c *controllableTestClock) Set(ts time.Time) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = ts.UTC()
	return c.now
}

type installedPolicyTransport struct {
	mu               sync.Mutex
	revision         string
	revSeq           uint64
	documents        map[string][]byte
	assets           map[string][]byte
	offline          bool
	delisted         bool
	killSwitchSet    bool
	killSwitchActive bool
	killSwitchRev    uint64
	killSwitchReason string
	currentCalls     atomic.Int32
	beforeRoundTrip  func(request *http.Request) (*http.Response, error, bool)
}

func (t *installedPolicyTransport) bumpRevisionLocked() {
	t.revSeq++
	t.revision = fmt.Sprintf("%040x", 0x1000+t.revSeq)
}

func (t *installedPolicyTransport) currentRevision() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.revision
}

func (t *installedPolicyTransport) setOffline(offline bool) {
	t.mu.Lock()
	t.offline = offline
	t.mu.Unlock()
}

func (t *installedPolicyTransport) setDelisted(delisted bool) {
	t.mu.Lock()
	t.delisted = delisted
	t.bumpRevisionLocked()
	t.mu.Unlock()
}

func (t *installedPolicyTransport) setBlocked(blocked bool) {
	t.mu.Lock()
	t.delisted = false
	t.killSwitchSet = true
	t.killSwitchActive = blocked
	t.killSwitchRev++
	if blocked {
		t.killSwitchReason = "security-review-revoked"
	} else {
		t.killSwitchReason = ""
	}
	t.bumpRevisionLocked()
	t.mu.Unlock()
}

func (t *installedPolicyTransport) setKillSwitchState(active bool, rev uint64, reason string) {
	t.mu.Lock()
	t.delisted = false
	t.killSwitchSet = true
	t.killSwitchActive = active
	t.killSwitchRev = rev
	t.killSwitchReason = reason
	t.bumpRevisionLocked()
	t.mu.Unlock()
}

func (t *installedPolicyTransport) setBeforeRoundTrip(fn func(request *http.Request) (*http.Response, error, bool)) {
	t.mu.Lock()
	t.beforeRoundTrip = fn
	t.mu.Unlock()
}

func (t *installedPolicyTransport) advanceVersion(tb testing.TB, version string) {
	tb.Helper()
	pkgBytes := buildPolicyManagedWebPackage(tb, policyTestAppID, version)
	assetName := policyTestAppID + "-" + version + "-" + publicappregistry.ManagedWebTargetID + ".nimiapp"
	assetURL := policyTestRepo + "/releases/download/v" + version + "/" + assetName
	docs := buildPolicyManagedWebRegistryDocs(tb, policyTestAppID, version, pkgBytes, assetName, assetURL, policyTestRepo)
	t.mu.Lock()
	for k, v := range docs {
		t.documents[k] = v
	}
	t.assets[assetURL] = pkgBytes
	t.bumpRevisionLocked()
	t.mu.Unlock()
}

func (t *installedPolicyTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	t.mu.Lock()
	hook := t.beforeRoundTrip
	t.mu.Unlock()
	if hook != nil {
		if resp, err, handled := hook(request); handled {
			return resp, err
		}
	}
	t.mu.Lock()
	offline := t.offline
	delisted := t.delisted
	ksSet := t.killSwitchSet
	ksActive := t.killSwitchActive
	ksRev := t.killSwitchRev
	ksReason := t.killSwitchReason
	revision := t.revision
	documents := t.documents
	assets := t.assets
	t.mu.Unlock()

	if request.URL.String() == registrytest.Current {
		t.currentCalls.Add(1)
	}
	if offline {
		return nil, errors.New("simulated registry network unreachable")
	}
	if request.URL.Host == "registry.nimi.ai" {
		t.mu.Lock()
		defer t.mu.Unlock()
		raw := documents["index.json"]
		if delisted || ksSet {
			var index map[string]any
			if err := json.Unmarshal(raw, &index); err != nil {
				return nil, err
			}
			if delisted {
				index["apps"] = map[string]any{}
			} else if ksSet {
				apps := index["apps"].(map[string]any)
				if row, ok := apps[policyTestAppID].(map[string]any); ok {
					var reason any
					if ksActive {
						reason = ksReason
					}
					row["kill_switch"] = map[string]any{
						"active":   ksActive,
						"reason":   reason,
						"revision": ksRev,
					}
				}
			}
			encoded, err := json.Marshal(index)
			if err != nil {
				return nil, err
			}
			return registrytest.Serve(request, revision, documents, encoded)
		}
		return registrytest.Serve(request, revision, documents, raw)
	}
	t.mu.Lock()
	asset, ok := assets[request.URL.String()]
	t.mu.Unlock()
	if ok {
		return policyHTTPResponse(request, http.StatusOK, asset), nil
	}
	return policyHTTPResponse(request, http.StatusNotFound, nil), nil
}

func policyHTTPResponse(request *http.Request, status int, body []byte) *http.Response {
	return &http.Response{
		StatusCode:    status,
		Status:        http.StatusText(status),
		Header:        make(http.Header),
		Body:          io.NopCloser(bytes.NewReader(body)),
		ContentLength: int64(len(body)),
		Request:       request,
	}
}

func buildPolicyManagedWebAppInfoJSON(tb testing.TB, appID, version string) []byte {
	tb.Helper()
	icon := image.NewNRGBA(image.Rect(0, 0, 128, 128))
	icon.Set(64, 64, color.NRGBA{R: 35, G: 165, B: 220, A: 255})
	var iconBuf bytes.Buffer
	if err := png.Encode(&iconBuf, icon); err != nil {
		tb.Fatal(err)
	}
	raw, err := json.Marshal(nimiapppackage.AppInfo{
		Format:                 "nimi.app-info/v1",
		AppID:                  appID,
		Version:                version,
		TargetID:               nimiapppackage.ManagedWebTargetID,
		DisplayName:            "Policy App",
		Summary:                "Verified installed launch policy test App.",
		Icon:                   nimiapppackage.AppInfoIcon{MediaType: "image/png", DataBase64: base64.StdEncoding.EncodeToString(iconBuf.Bytes())},
		ReadmeMarkdown:         "Installed launch policy test.",
		ReleaseNotesMarkdown:   "Release " + version,
		License:                nimiapppackage.AppInfoLicense{Identifier: "MIT", Text: "MIT\n"},
		Carriers:               []string{"managed-web"},
		SurfaceTone:            "dark",
		AccessMode:             "auth-required",
		AppAccess:              []string{"runtime.consume"},
		AISlots:                []nimiapppackage.DeclaredAISlot{},
		CapabilityContractRefs: []string{},
		StoragePolicy:          nimiapppackage.AppInfoStoragePolicy{Kind: "nimi-mediated-default"},
	})
	if err != nil {
		tb.Fatal(err)
	}
	return raw
}

func buildPolicyManagedWebPackage(tb testing.TB, appID, version string) []byte {
	tb.Helper()
	appInfoBytes := buildPolicyManagedWebAppInfoJSON(tb, appID, version)
	manifestBytes, err := json.Marshal(map[string]any{
		"format":        "nimi.app-package/v2",
		"app_id":        appID,
		"version":       version,
		"target_id":     nimiapppackage.ManagedWebTargetID,
		"os":            "any",
		"arch":          "any",
		"runtime_entry": nimiapppackage.ManagedWebRuntimeEntry,
		"native_trust": map[string]any{
			"posture":             "nimi-managed-carrier",
			"certificate_subject": nil,
		},
		"execution_profile": map[string]any{
			"launch_mode": nimiapppackage.ManagedWebExecutionProfileRef,
		},
	})
	if err != nil {
		tb.Fatal(err)
	}
	type entry struct {
		name string
		data []byte
	}
	entries := []entry{
		{"LICENSE", []byte("MIT\n")},
		{"app-info.json", appInfoBytes},
		{"manifest.json", manifestBytes},
		{"nimi.app.yaml", []byte("schema_version: 2\napp_id: " + appID + "\nversion: " + version + "\ndisplay_name: Policy App\ncarriers: [managed-web]\nsurface_tone: dark\naccess_mode: auth-required\ncapability_contract_refs: []\nstorage_policy: { kind: nimi-mediated-default }\napp_access:\n  - runtime.consume\n")},
		{"payload/assets/app.js", []byte("console.log('policy-test');\n")},
		{nimiapppackage.ManagedWebRuntimeEntry, []byte("<!doctype html><html><body>policy-test</body></html>")},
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
			tb.Fatal(err)
		}
		if _, err := w.Write(e.data); err != nil {
			tb.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		tb.Fatal(err)
	}
	return out.Bytes()
}

func buildPolicyManagedWebRegistryDocs(tb testing.TB, appID, version string, pkgBytes []byte, assetName, assetURL, repo string) map[string][]byte {
	tb.Helper()
	mustJSON := func(v any) []byte {
		b, err := json.Marshal(v)
		if err != nil {
			tb.Fatal(err)
		}
		return b
	}
	pkgSHA := sha256.Sum256(pkgBytes)
	pkgSHAHex := hex.EncodeToString(pkgSHA[:])
	descriptorID := appID + "@" + version
	descriptorPath := "descriptors/" + appID + "/" + version + ".json"
	tag := "v" + version
	sourceCommit := strings.Repeat("c", 40)

	infoRaw := buildPolicyManagedWebAppInfoJSON(tb, appID, version)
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

func resolvePolicyFixture(t *testing.T, client *publicappregistry.Client) publicappregistry.ApprovedTargetSelector {
	t.Helper()
	_, expectedOS, expectedArch, err := publicappregistry.CurrentPlatformTarget()
	if err != nil {
		t.Skip("requires admitted desktop platform")
	}
	snapshot, err := client.Load(context.Background())
	if err != nil {
		t.Fatalf("load registry snapshot: %v", err)
	}
	resolved, err := snapshot.Resolve(context.Background(), policyTestAppID, publicappregistry.ManagedWebTargetID, expectedOS, expectedArch)
	if err != nil {
		t.Fatalf("resolve managed-web target: %v", err)
	}
	return resolved.Selector
}

func newInstalledLaunchPolicyFixture(t *testing.T, clock *controllableTestClock) (*Coordinator, *publicappregistry.Client, *localappkernel.Kernel, *installedPolicyTransport) {
	t.Helper()
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	pkgBytes := buildPolicyManagedWebPackage(t, policyTestAppID, policyTestVersion)
	assetName := policyTestAppID + "-" + policyTestVersion + "-" + publicappregistry.ManagedWebTargetID + ".nimiapp"
	assetURL := policyTestRepo + "/releases/download/v" + policyTestVersion + "/" + assetName
	docs := buildPolicyManagedWebRegistryDocs(t, policyTestAppID, policyTestVersion, pkgBytes, assetName, assetURL, policyTestRepo)

	transport := &installedPolicyTransport{
		revision:  strings.Repeat("a", 40),
		documents: docs,
		assets:    map[string][]byte{assetURL: pkgBytes},
	}
	prevTransport := http.DefaultTransport
	http.DefaultTransport = transport
	// Restore DefaultTransport AFTER coordinators close (t.Cleanup runs LIFO).
	t.Cleanup(func() { http.DefaultTransport = prevTransport })

	dataRoot := t.TempDir()
	client := publicappregistry.NewSignedClient(registrytest.PublicKey())
	kernel := reopenLaunchPolicyKernel(t, dataRoot, clock)
	coordinator := reopenLaunchPolicyCoordinator(t, client, kernel, clock)
	return coordinator, client, kernel, transport
}

func reopenLaunchPolicyKernel(t *testing.T, dataRoot string, clock *controllableTestClock) *localappkernel.Kernel {
	t.Helper()
	identity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	databasePath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(context.Background(), databasePath, identity, localappkernel.Options{
		HostInstallID: "policy-fixture-host",
		DataRoot:      dataRoot,
		Now:           clock.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	return kernel
}

func reopenLaunchPolicyCoordinator(t *testing.T, client *publicappregistry.Client, kernel *localappkernel.Kernel, clock *controllableTestClock) *Coordinator {
	t.Helper()
	coordinator, err := NewCoordinator(client, kernel, slog.New(slog.NewTextHandler(io.Discard, nil)), auditlog.New(64))
	if err != nil {
		t.Fatal(err)
	}
	coordinator.SetClock(clock.Now)
	var digest protectedlocal.Identifier
	digest[0] = 0x51
	carrier := protectedlocal.ManagedWebCarrier{
		ExecutablePath:   filepath.Join(kernel.DataRoot(), "Product", "0.3.0", "NimiAppHost"),
		ExecutableDigest: digest,
	}
	coordinator.SetManagedWebCarrierResolver(protectedlocal.ManagedWebCarrierResolverFunc(func(context.Context) (protectedlocal.ManagedWebCarrier, error) {
		return carrier, nil
	}))
	t.Cleanup(func() { _ = coordinator.Close() })
	return coordinator
}

func waitBackgroundPolicyRefreshes(t *testing.T, coordinator *Coordinator) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		coordinator.policyRefreshWG.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for background policy refreshes to finish")
	}
}

func execSQLitePolicyDDL(t *testing.T, dbPath string, statements ...string) {
	t.Helper()
	rawDB, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rawDB.Close() }()
	for _, stmt := range statements {
		if _, err := rawDB.ExecContext(context.Background(), stmt); err != nil {
			t.Fatalf("exec %q: %v", stmt, err)
		}
	}
}

func TestVerifiedInstalledLaunchZeroBlockUnderStalledRegistryAndDedupedBackgroundRevocation(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatalf("install verified app: %v", err)
	}
	handle := installed.Registration.RegistrationHandle

	// (a) Configure GitHub mock to stall for 5s (or until context cancel).
	// Installed verified launch with valid local approval MUST admit in <50ms!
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

	t0 := time.Now()
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("PrepareInstalledLaunch under 5s stall: %v", err)
	}
	prepareElapsed := time.Since(t0)
	if prepareElapsed >= 50*time.Millisecond {
		t.Fatalf("PrepareInstalledLaunch blocked for %v under 5s Registry stall, want <50ms", prepareElapsed)
	}

	// Wait until the single background refresh has entered the stalled transport.
	select {
	case <-stallEntered:
	case <-time.After(time.Second):
		t.Fatal("background policy refresh did not start after PrepareInstalledLaunch")
	}

	// Bind + Rebind while background refresh is in flight MUST also complete in <50ms and NOT start extra refreshes!
	t1 := time.Now()
	if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("WithInstalledLaunch (bind) under 5s stall: %v", err)
	}
	if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("WithInstalledLaunch (rebind) under 5s stall: %v", err)
	}
	bindRebindElapsed := time.Since(t1)
	if bindRebindElapsed >= 50*time.Millisecond {
		t.Fatalf("Bind+Rebind blocked for %v under 5s Registry stall, want <50ms", bindRebindElapsed)
	}

	close(releaseStall)
	waitBackgroundPolicyRefreshes(t, coordinator)
	if got := stallCalls.Load(); got != 1 {
		t.Fatalf("stalled background refresh calls across Prepare+Bind+Rebind = %d, want 1", got)
	}

	// (b) After cooldown expires, a newly published kill-switch is fetched ONCE across
	// Prepare+Bind+Rebind in the background and persists so the NEXT launch is hard-blocked even offline.
	transport.setBeforeRoundTrip(nil)
	transport.currentCalls.Store(0)

	// Within 60s cooldown, launches do not trigger another background refresh.
	clock.Advance(30 * time.Second)
	transport.setBlocked(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("launch within cooldown failed: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)
	if got := transport.currentCalls.Load(); got != 0 {
		t.Fatalf("expected 0 refreshes within 60s cooldown, got %d", got)
	}

	// Past 60s cooldown: gate the kill-switch response briefly so Prepare+Bind+Rebind all run
	// while the single background refresh is in flight, proving dedupe=1 and subsequent offline hard-block.
	clock.Advance(35 * time.Second)
	revocationEntered := make(chan struct{}, 1)
	releaseRevocation := make(chan struct{})
	transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
		if request.URL.String() == registrytest.Current {
			select {
			case revocationEntered <- struct{}{}:
			default:
			}
			select {
			case <-releaseRevocation:
			case <-request.Context().Done():
				return nil, request.Context().Err(), true
			}
		}
		return nil, nil, false
	})
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("local-first Prepare before background revocation: %v", err)
	}
	select {
	case <-revocationEntered:
	case <-time.After(time.Second):
		t.Fatal("background revocation refresh did not start after cooldown")
	}
	if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("local-first Bind while background revocation in flight: %v", err)
	}
	if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("local-first Rebind while background revocation in flight: %v", err)
	}
	close(releaseRevocation)
	transport.setBeforeRoundTrip(nil)
	waitBackgroundPolicyRefreshes(t, coordinator)
	if got := transport.currentCalls.Load(); got != 1 {
		t.Fatalf("background revocation refresh calls across Prepare+Bind+Rebind = %d, want 1", got)
	}

	stored, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || stored.Status != localappkernel.VerifiedPolicyBlocked || stored.PolicyRevision != 1 {
		t.Fatalf("background revocation did not persist policy_blocked rev=1: %+v err=%v", stored, err)
	}

	// NEXT launch MUST be hard-blocked even offline!
	transport.setOffline(true)
	var blocked *publicappregistry.PolicyBlockedError
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("revoked app unexpectedly launched offline")
		return nil
	}); !errors.As(err, &blocked) || blocked.Revision != 1 {
		t.Fatalf("offline launch after background revocation = %v, want PolicyBlockedError rev=1", err)
	}

	// (c) Lifting kill-switch online unblocks on the FIRST online launch attempt.
	clock.Advance(time.Minute)
	transport.setBlocked(false)
	transport.setOffline(false)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("first online launch after lifting kill-switch failed: %v", err)
	}
	stored, err = kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || stored.Status != localappkernel.VerifiedPolicyAllowed || stored.PolicyRevision != 2 {
		t.Fatalf("lifted kill-switch did not persist allowed rev=2: %+v err=%v", stored, err)
	}
}

func TestVerifiedInstalledLaunchQuiesceAndCloseCancelAndAwaitBackgroundRefreshes(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatal(err)
	}
	handle := installed.Registration.RegistrationHandle

	// 1. QuiesceDataRootContext cancels and awaits an in-flight stalled background refresh.
	entered := make(chan struct{}, 1)
	var canceledBeforeQuiesceReturn atomic.Bool
	transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
		if request.URL.String() == registrytest.Current {
			select {
			case entered <- struct{}{}:
			default:
			}
			<-request.Context().Done()
			canceledBeforeQuiesceReturn.Store(true)
			return nil, request.Context().Err(), true
		}
		return nil, nil, false
	})

	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("PrepareInstalledLaunch before quiesce: %v", err)
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("background refresh did not enter transport before quiesce")
	}

	quiesceStart := time.Now()
	if err := coordinator.QuiesceDataRootContext(ctx); err != nil {
		t.Fatalf("QuiesceDataRootContext: %v", err)
	}
	if time.Since(quiesceStart) >= time.Second {
		t.Fatalf("QuiesceDataRootContext took too long (%v) to cancel stalled background refresh", time.Since(quiesceStart))
	}
	if !canceledBeforeQuiesceReturn.Load() {
		t.Fatal("QuiesceDataRootContext returned before in-flight background refresh exited")
	}
	// Stored approval must remain untouched after canceled refresh.
	stored, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || stored.Status != localappkernel.VerifiedPolicyAllowed || !stored.VerifiedAt.Equal(start) {
		t.Fatalf("canceled background refresh mutated stored policy: %+v err=%v", stored, err)
	}

	// 2. ResumeDataRootAfterAbort restores background refreshes, then Close() cancels & awaits cleanly.
	coordinator.ResumeDataRootAfterAbort()
	entered2 := make(chan struct{}, 1)
	var canceledBeforeCloseReturn atomic.Bool
	transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
		if request.URL.String() == registrytest.Current {
			select {
			case entered2 <- struct{}{}:
			default:
			}
			<-request.Context().Done()
			canceledBeforeCloseReturn.Store(true)
			return nil, request.Context().Err(), true
		}
		return nil, nil, false
	})

	clock.Advance(2 * time.Minute)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("PrepareInstalledLaunch after ResumeDataRootAfterAbort: %v", err)
	}
	select {
	case <-entered2:
	case <-time.After(time.Second):
		t.Fatal("background refresh did not run after ResumeDataRootAfterAbort")
	}

	if err := coordinator.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if !canceledBeforeCloseReturn.Load() {
		t.Fatal("Close returned before in-flight background refresh exited")
	}
}

func TestVerifiedInstalledLaunchUsesLocalApprovalAfterLongOutageAndRestart(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatalf("install verified app: %v", err)
	}
	handle := installed.Registration.RegistrationHandle
	transport.setOffline(true)
	clock.Advance(30 * 24 * time.Hour)
	dataRoot := kernel.DataRoot()
	if err := coordinator.Close(); err != nil {
		t.Fatal(err)
	}
	if err := kernel.Close(); err != nil {
		t.Fatal(err)
	}
	kernel = reopenLaunchPolicyKernel(t, dataRoot, clock)
	client = publicappregistry.NewSignedClient(registrytest.PublicKey())
	coordinator = reopenLaunchPolicyCoordinator(t, client, kernel, clock)

	prepareAndBind := func(t *testing.T) {
		t.Helper()
		callbacks := 0
		useLaunch := func(launch InstalledLaunch) error {
			callbacks++
			if launch.Release.ReleaseRef != installed.Release.ReleaseRef {
				t.Fatalf("launch release = %s, want %s", launch.Release.ReleaseRef, installed.Release.ReleaseRef)
			}
			return nil
		}
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, useLaunch); err != nil {
			t.Fatalf("offline prepare: %v", err)
		}
		if err := coordinator.WithInstalledLaunch(ctx, handle, useLaunch); err != nil {
			t.Fatalf("offline bind: %v", err)
		}
		if callbacks != 2 {
			t.Fatalf("prepare and bind invoked %d callbacks, want 2", callbacks)
		}
	}
	t.Run("long_outage_after_restart", prepareAndBind)
	t.Run("clock_before_approval", func(t *testing.T) {
		clock.Set(start.Add(-time.Hour))
		prepareAndBind(t)
	})
	waitBackgroundPolicyRefreshes(t, coordinator)

	stored, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || stored.Status != localappkernel.VerifiedPolicyAllowed || !stored.VerifiedAt.Equal(start) {
		t.Fatalf("offline use or restart changed approval: %+v err=%v", stored, err)
	}

	transport.setOffline(false)
	reverifiedAt := start.Add(31 * 24 * time.Hour)
	clock.Set(reverifiedAt)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("online launch with background refresh: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)
	stored, err = kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || stored.Status != localappkernel.VerifiedPolicyAllowed || !stored.VerifiedAt.Equal(reverifiedAt) {
		t.Fatalf("background online re-verification did not update approval: %+v err=%v", stored, err)
	}

	t.Run("missing_signed_head_never_refreshes_and_fails_closed_without_approval", func(t *testing.T) {
		clock.Advance(2 * time.Minute)
		transport.mu.Lock()
		transport.bumpRevisionLocked()
		transport.mu.Unlock()
		transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
			if request.URL.String() == registrytest.Current {
				return policyHTTPResponse(request, http.StatusNotFound, nil), nil, true
			}
			return nil, nil, false
		})
		defer transport.setBeforeRoundTrip(nil)

		// Invalid Registry evidence in background refresh MUST NOT update VerifiedAt.
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("local-first launch with existing valid approval failed: %v", err)
		}
		waitBackgroundPolicyRefreshes(t, coordinator)
		storedAfterInvalid, getErr := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
		if getErr != nil || !storedAfterInvalid.VerifiedAt.Equal(reverifiedAt) {
			t.Fatalf("invalid Registry snapshot mutated stored approval: %+v err=%v", storedAfterInvalid, getErr)
		}

		// Without a stored approval, missing signed head fails closed with ErrInvalidRegistrySnapshot.
		if err := kernel.PackageLifecycle().DeleteVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID()); err != nil {
			t.Fatal(err)
		}
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			t.Fatal("launch authorized despite missing signed head in Registry snapshot")
			return nil
		}); !errors.Is(err, publicappregistry.ErrInvalidRegistrySnapshot) {
			t.Fatalf("missing signed head error = %v, want ErrInvalidRegistrySnapshot", err)
		}
	})
}

func TestVerifiedInstalledLaunchMissingPriorPolicyRecordRequiresOnline(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatal(err)
	}
	handle := installed.Registration.RegistrationHandle
	dataRoot := kernel.DataRoot()
	databasePath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}

	// Simulate an existing pre-policy installation with no row in verified_app_policy_verification.
	if err := coordinator.Close(); err != nil {
		t.Fatal(err)
	}
	if err := kernel.Close(); err != nil {
		t.Fatal(err)
	}
	rawDB, err := sql.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rawDB.ExecContext(ctx, `DELETE FROM verified_app_policy_verification`); err != nil {
		_ = rawDB.Close()
		t.Fatal(err)
	}
	if err := rawDB.Close(); err != nil {
		t.Fatal(err)
	}

	kernel = reopenLaunchPolicyKernel(t, dataRoot, clock)
	client = publicappregistry.NewSignedClient(registrytest.PublicKey())
	coordinator = reopenLaunchPolicyCoordinator(t, client, kernel, clock)

	// Offline launch MUST fail closed without a verifiable prior policy record.
	transport.setOffline(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("launch unexpectedly succeeded with no prior policy record")
		return nil
	}); !errors.Is(err, publicappregistry.ErrRegistryUnavailable) {
		t.Fatalf("missing policy record offline error = %v, want ErrRegistryUnavailable", err)
	}

	// Online verification succeeds synchronously and establishes the verification record.
	transport.setOffline(false)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("online launch after missing record failed: %v", err)
	}

	// The target can now launch locally while the Registry is unavailable.
	transport.setOffline(true)
	clock.Advance(time.Hour)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("offline launch after establishing record failed: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)
}

func TestVerifiedInstalledLaunchKnownDenyKillSwitchDelistedAndRevocationBeatLocalApproval(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatal(err)
	}
	handle := installed.Registration.RegistrationHandle

	// 1. Live kill-switch observed by background refresh persists deny over prior approval,
	// so the next launch is hard-blocked both online and offline.
	clock.Advance(time.Hour)
	transport.setBlocked(true)
	var blocked *publicappregistry.PolicyBlockedError
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil && !errors.As(err, &blocked) {
		t.Fatalf("initial launch triggering revocation refresh: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)

	blocked = nil
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("kill-switched app unexpectedly launched online")
		return nil
	}); !errors.As(err, &blocked) {
		t.Fatalf("online kill-switch error = %v, want PolicyBlockedError", err)
	}

	// The observed kill switch still blocks launch when the Registry is unavailable.
	clock.Advance(time.Hour)
	transport.setOffline(true)
	blocked = nil
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("kill-switched app unexpectedly bypassed deny offline")
		return nil
	}); !errors.As(err, &blocked) {
		t.Fatalf("offline after known kill-switch error = %v, want PolicyBlockedError", err)
	}

	// Lifting kill-switch online restores launch on the first attempt and persists allowed.
	clock.Advance(time.Hour)
	transport.setBlocked(false)
	transport.setOffline(false)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("launch after kill-switch lifted failed: %v", err)
	}

	// 2. Live delisted/absent row observed by background refresh persists row_absent over prior allow.
	clock.Advance(time.Hour)
	transport.setDelisted(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil && !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("initial launch triggering delisted refresh: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("delisted app unexpectedly launched online")
		return nil
	}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("online delisted error = %v, want ErrCatalogAppNotFound", err)
	}

	// The observed absent row still blocks launch when the Registry is unavailable.
	clock.Advance(time.Hour)
	transport.setOffline(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("delisted app unexpectedly bypassed absent row offline")
		return nil
	}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("offline after known delisted error = %v, want ErrCatalogAppNotFound", err)
	}

	// Restore row online, verify allow, then test offline update rejection + integrity/revocation.
	clock.Advance(time.Hour)
	transport.setDelisted(false)
	transport.setOffline(false)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("launch after row restored failed: %v", err)
	}

	// 3. New install and update continue requiring live online Registry even with valid local approval.
	transport.advanceVersion(t, "1.2.4")
	updateSelector := resolvePolicyFixture(t, client)
	transport.setOffline(true)
	if _, err := coordinator.StartUpdate(ctx, updateSelector, handle, policyTestVersion, func(string) error { return nil }); !errors.Is(err, publicappregistry.ErrRegistryUnavailable) {
		t.Fatalf("offline StartUpdate error = %v, want ErrRegistryUnavailable", err)
	}

	// 4. Installation entry/integrity mismatch immediately blocks while the Registry is offline.
	entryPath := filepath.Join(installed.Registration.ProjectRoot, filepath.FromSlash(nimiapppackage.ManagedWebRuntimeEntry))
	originalEntry, err := os.ReadFile(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(entryPath); err != nil {
		t.Fatal(err)
	}
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("missing runtime entry launched under local approval")
		return nil
	}); err == nil {
		t.Fatal("expected missing runtime entry to fail under local approval")
	}
	if err := os.WriteFile(entryPath, originalEntry, 0o644); err != nil {
		t.Fatal(err)
	}

	// 5. Local revocation (tombstoned registration) immediately blocks while the Registry is offline.
	if err := kernel.Registrations().Tombstone(ctx, handle); err != nil {
		t.Fatal(err)
	}
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("tombstoned registration launched under local approval")
		return nil
	}); !errors.Is(err, ErrInstalledLaunch) {
		t.Fatalf("tombstoned offline launch error = %v, want ErrInstalledLaunch", err)
	}
}

func TestVerifiedInstalledLaunchDenyPersistenceFailureStaysFailClosed(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatal(err)
	}
	handle := installed.Registration.RegistrationHandle
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(kernel.DataRoot())
	if err != nil {
		t.Fatal(err)
	}

	// Inject real SQLite failure on BOTH UPDATE and DELETE so the stale valid
	// stored approval stays on disk.
	execSQLitePolicyDDL(t, dbPath,
		`CREATE TRIGGER test_fail_policy_update BEFORE UPDATE ON verified_app_policy_verification
		 BEGIN SELECT RAISE(ABORT, 'simulated sqlite write failure'); END`,
		`CREATE TRIGGER test_fail_policy_delete BEFORE DELETE ON verified_app_policy_verification
		 BEGIN SELECT RAISE(ABORT, 'simulated sqlite delete failure'); END`,
	)

	// 1. Observe policy_blocked via background refresh while SQLite writes fail.
	clock.Advance(time.Hour)
	transport.setBlocked(true)
	var blocked *publicappregistry.PolicyBlockedError
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil && !errors.As(err, &blocked) {
		t.Fatalf("initial launch triggering background revocation: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)

	// Stale allow row is still on disk because both UPDATE and DELETE failed.
	onDisk, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || onDisk.Status != localappkernel.VerifiedPolicyAllowed {
		t.Fatalf("expected stale allowed row to remain on disk during injected failure, got %+v err=%v", onDisk, err)
	}

	// Going offline MUST STILL immediately return PolicyBlockedError via the in-process deny barrier.
	clock.Advance(time.Hour)
	transport.setOffline(true)
	blocked = nil
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("prepare bypassed unpersisted kill-switch offline")
		return nil
	}); !errors.As(err, &blocked) || blocked.Revision != 1 {
		t.Fatalf("offline prepare after failed deny write = %v, want PolicyBlockedError rev=1", err)
	}
	blocked = nil
	if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("bind bypassed unpersisted kill-switch offline")
		return nil
	}); !errors.As(err, &blocked) || blocked.Revision != 1 {
		t.Fatalf("offline bind after failed deny write = %v, want PolicyBlockedError rev=1", err)
	}

	// Home disables launch for a known denial. A normal refresh of the same
	// signed table must flush the barrier without another launch attempt.
	execSQLitePolicyDDL(t, dbPath,
		`DROP TRIGGER test_fail_policy_update`,
		`DROP TRIGGER test_fail_policy_delete`,
	)
	transport.setOffline(false)
	if _, err := client.ListCurrentPlatformTargets(ctx); err != nil {
		t.Fatal(err)
	}
	transport.setOffline(true)
	persisted, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || persisted.Status != localappkernel.VerifiedPolicyBlocked || persisted.PolicyRevision != 1 {
		t.Fatalf("unchanged catalog did not persist pending denial: %+v err=%v", persisted, err)
	}
	blocked = nil
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("prepare bypassed recovered deny barrier")
		return nil
	}); !errors.As(err, &blocked) || blocked.Revision != 1 {
		t.Fatalf("offline prepare after sqlite recovery = %v, want PolicyBlockedError rev=1", err)
	}

	// Lift kill-switch online with strictly incremented PolicyRevision (rev=2).
	clock.Advance(time.Hour)
	transport.setBlocked(false)
	transport.setOffline(false)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("online launch after kill-switch lift rev=2 failed: %v", err)
	}
	lifted, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || lifted.Status != localappkernel.VerifiedPolicyAllowed || lifted.PolicyRevision != 2 {
		t.Fatalf("kill-switch lift did not persist allowed rev=2: %+v err=%v", lifted, err)
	}
	// Local approval is cleanly restored after rev=2 lift.
	clock.Advance(time.Hour)
	transport.setOffline(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("offline launch after lift failed: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)

	// 2. Repeat real persistence failure for row_absent over a stored approval.
	execSQLitePolicyDDL(t, dbPath,
		`CREATE TRIGGER test_fail_policy_update BEFORE UPDATE ON verified_app_policy_verification
		 BEGIN SELECT RAISE(ABORT, 'simulated sqlite write failure'); END`,
		`CREATE TRIGGER test_fail_policy_delete BEFORE DELETE ON verified_app_policy_verification
		 BEGIN SELECT RAISE(ABORT, 'simulated sqlite delete failure'); END`,
	)
	clock.Advance(time.Hour)
	transport.setOffline(false)
	transport.setDelisted(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil && !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("initial launch triggering delisted background refresh: %v", err)
	}
	waitBackgroundPolicyRefreshes(t, coordinator)

	// Stale allowed row is still on disk; offline launch MUST still return ErrCatalogAppNotFound.
	clock.Advance(time.Hour)
	transport.setOffline(true)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("prepare bypassed unpersisted row_absent offline")
		return nil
	}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("offline prepare after failed row_absent write = %v, want ErrCatalogAppNotFound", err)
	}
	if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("bind bypassed unpersisted row_absent offline")
		return nil
	}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("offline bind after failed row_absent write = %v, want ErrCatalogAppNotFound", err)
	}

	// SQLite recovers while offline. Closing without a new catalog read
	// must flush the pending absence before the in-memory barrier disappears.
	execSQLitePolicyDDL(t, dbPath,
		`DROP TRIGGER test_fail_policy_update`,
		`DROP TRIGGER test_fail_policy_delete`,
	)
	if err := coordinator.Close(); err != nil {
		t.Fatal(err)
	}
	coordinator = reopenLaunchPolicyCoordinator(t, publicappregistry.NewSignedClient(registrytest.PublicKey()), kernel, clock)
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
		t.Fatal("prepare bypassed recovered row_absent barrier")
		return nil
	}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		t.Fatalf("offline prepare after sqlite recovery = %v, want ErrCatalogAppNotFound", err)
	}
	persisted, err = kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
	if err != nil || persisted.Status != localappkernel.VerifiedPolicyRowAbsent {
		t.Fatalf("pending row_absent barrier was not persisted after sqlite recovery: %+v err=%v", persisted, err)
	}
}

func TestVerifiedInstalledLaunchOutOfOrderAllowNeverOverwritesNewerDeny(t *testing.T) {
	runCase := func(t *testing.T, mode string) {
		ctx := context.Background()
		start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
		clock := newControllableTestClock(start)
		coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

		selector := resolvePolicyFixture(t, client)
		installed, err := coordinator.Install(ctx, selector)
		if err != nil {
			t.Fatal(err)
		}
		handle := installed.Registration.RegistrationHandle
		key := verifiedPolicyKey{
			appID:        installed.Release.AppID,
			releaseRef:   installed.Release.ReleaseRef,
			descriptorID: selector.DescriptorID(),
			targetID:     selector.TargetID(),
		}
		oldRev := transport.currentRevision()

		enteredOldFetch := make(chan struct{})
		releaseOldFetch := make(chan struct{})
		var gateUsed atomic.Bool
		transport.setBeforeRoundTrip(func(request *http.Request) (*http.Response, error, bool) {
			if request.URL.String() == registrytest.Current {
				if gateUsed.CompareAndSwap(false, true) {
					close(enteredOldFetch)
					<-releaseOldFetch
					transport.mu.Lock()
					defer transport.mu.Unlock()
					resp, e := registrytest.Serve(request, oldRev, transport.documents, transport.documents["index.json"])
					return resp, e, true
				}
			}
			return nil, nil, false
		})

		// Launch triggers background refresh A (older allow); wait until it pauses in Registry fetch.
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("local-first PrepareInstalledLaunch: %v", err)
		}
		<-enteredOldFetch

		// While background refresh A is paused, a newer deny is observed.
		if mode == "kill-switch" {
			clock.Advance(time.Minute)
			transport.setBlocked(true)
			seq, obsAt := coordinator.BeginPolicyObservation()
			coordinator.observeTestKillSwitch(ctx, installed.Release.AppID, "security-review-revoked", 1, transport.currentRevision(), seq, obsAt)
		} else {
			clock.Advance(-time.Minute)
			transport.setDelisted(true)
			seq, obsAt := coordinator.BeginPolicyObservation()
			coordinator.recordObservedPolicyDeny(ctx, key, localappkernel.VerifiedPolicyRowAbsent, "", 0, transport.currentRevision(), seq, obsAt)
		}

		// Unblock stale older background refresh A and wait for it to finish.
		close(releaseOldFetch)
		waitBackgroundPolicyRefreshes(t, coordinator)

		// DB MUST still hold the newer deny, and subsequent offline launches MUST remain blocked/absent.
		got, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, selector.DescriptorID(), selector.TargetID())
		if err != nil {
			t.Fatal(err)
		}
		if mode == "kill-switch" && (got.Status != localappkernel.VerifiedPolicyBlocked || got.PolicyRevision != 1) {
			t.Fatalf("DB policy after race = %+v, want policy_blocked rev=1", got)
		}
		if mode == "row-absent" && got.Status != localappkernel.VerifiedPolicyRowAbsent {
			t.Fatalf("DB policy after race = %+v, want row_absent", got)
		}

		transport.setBeforeRoundTrip(nil)
		transport.setOffline(true)
		clock.Advance(time.Minute)
		offlineErr := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			t.Fatal("offline launch bypassed newer deny after race")
			return nil
		})
		if mode == "kill-switch" {
			var blocked *publicappregistry.PolicyBlockedError
			if !errors.As(offlineErr, &blocked) || blocked.Revision != 1 {
				t.Fatalf("offline error after kill-switch race = %v, want PolicyBlockedError rev=1", offlineErr)
			}
		} else if !errors.Is(offlineErr, publicappregistry.ErrCatalogAppNotFound) {
			t.Fatalf("offline error after row-absent race = %v, want ErrCatalogAppNotFound", offlineErr)
		}

		// Clean lift / restore restores allow and local approval.
		clock.Advance(time.Minute)
		transport.setOffline(false)
		if mode == "kill-switch" {
			transport.setBlocked(false)
		} else {
			transport.setDelisted(false)
		}
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("launch after lift/restore failed: %v", err)
		}
		clock.Advance(time.Minute)
		transport.setOffline(true)
		if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("local approval launch after lift/restore failed: %v", err)
		}
		waitBackgroundPolicyRefreshes(t, coordinator)
	}

	t.Run("kill-switch", func(t *testing.T) { runCase(t, "kill-switch") })
	t.Run("row-absent", func(t *testing.T) { runCase(t, "row-absent") })
}

func TestVerifiedInstalledLaunchRestartStaleOnlineAllowRespectsPersistedDeny(t *testing.T) {
	t.Run("policy_blocked_lower_and_equal_rev_then_higher_rev_lift", func(t *testing.T) {
		ctx := context.Background()
		start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
		clock := newControllableTestClock(start)
		coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

		selector := resolvePolicyFixture(t, client)
		installed, err := coordinator.Install(ctx, selector)
		if err != nil {
			t.Fatal(err)
		}
		handle := installed.Registration.RegistrationHandle
		dataRoot := kernel.DataRoot()
		key := verifiedPolicyKey{
			appID:        installed.Release.AppID,
			releaseRef:   installed.Release.ReleaseRef,
			descriptorID: selector.DescriptorID(),
			targetID:     selector.TargetID(),
		}

		// Persist policy_blocked rev=2 in SQLite via observed kill-switch.
		clock.Advance(time.Hour)
		transport.setKillSwitchState(true, 2, "security-revoked-v2")
		seq, obsAt := coordinator.BeginPolicyObservation()
		coordinator.observeTestKillSwitch(ctx, installed.Release.AppID, "security-revoked-v2", 2, transport.currentRevision(), seq, obsAt)

		var blocked *publicappregistry.PolicyBlockedError
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			t.Fatal("blocked app unexpectedly launched before restart")
			return nil
		}); !errors.As(err, &blocked) || blocked.Revision != 2 {
			t.Fatalf("pre-restart block error = %v, want PolicyBlockedError rev=2", err)
		}

		restartCoordinator := func() (*Coordinator, *localappkernel.Kernel) {
			t.Helper()
			if err := coordinator.Close(); err != nil {
				t.Fatal(err)
			}
			if err := kernel.Close(); err != nil {
				t.Fatal(err)
			}
			k := reopenLaunchPolicyKernel(t, dataRoot, clock)
			c := reopenLaunchPolicyCoordinator(t, publicappregistry.NewSignedClient(registrytest.PublicKey()), k, clock)
			return c, k
		}

		// An official absence after restart provides no evidence of a lift.
		coordinator, kernel = restartCoordinator()
		staleSeq, staleAt := coordinator.BeginPolicyObservation()
		transport.setDelisted(true)
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			t.Fatal("absent App unexpectedly launched")
			return nil
		}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
			t.Fatalf("confirmed absence returned %v, want ErrCatalogAppNotFound", err)
		}
		blocked = nil
		if err := coordinator.recordVerifiedAllowed(ctx, key, 3, strings.Repeat("f", 40), staleSeq, staleAt); !errors.As(err, &blocked) || blocked.Revision != 2 {
			t.Fatalf("older allow after absence returned %v, want PolicyBlockedError rev=2", err)
		}
		transport.setOffline(true)
		blocked = nil
		if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			t.Fatal("missing row displaced a known kill-switch during offline bind")
			return nil
		}); !errors.As(err, &blocked) || blocked.Revision != 2 {
			t.Fatalf("offline bind after absence returned %v, want PolicyBlockedError rev=2", err)
		}
		transport.setOffline(false)

		// Check both stale lower rev (1) and stale equal rev (2) after brand-new restarts.
		for _, staleRev := range []uint64{1, 2} {
			coordinator, kernel = restartCoordinator()
			clock.Advance(10 * time.Minute)
			transport.setKillSwitchState(false, staleRev, "")

			blocked = nil
			transport.setBeforeRoundTrip(func(req *http.Request) (*http.Response, error, bool) {
				if strings.Contains(req.URL.Path, "/descriptors/") {
					return nil, errors.New("descriptor should not be fetched for a known refusal"), true
				}
				return nil, nil, false
			})
			if _, err := coordinator.registry.Revalidate(ctx, selector); !errors.As(err, &blocked) || blocked.Revision != 2 {
				t.Fatalf("candidate with stale allow rev=%d: err=%v, want PolicyBlockedError rev=2 before enqueue", staleRev, err)
			}
			transport.setBeforeRoundTrip(nil)
			bindCalled := false
			blocked = nil
			err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
				bindCalled = true
				return nil
			})
			if !errors.As(err, &blocked) || blocked.Revision != 2 || blocked.Reason != "security-revoked-v2" {
				t.Fatalf("PrepareInstalledLaunch after restart with stale allow rev=%d: err=%v, want PolicyBlockedError rev=2", staleRev, err)
			}
			if bindCalled {
				t.Fatalf("PrepareInstalledLaunch invoked bind on stale allow rev=%d", staleRev)
			}

			coordinator.policyMu.Lock()
			barrier, hydrated := coordinator.policyDenyBarriers[key]
			coordinator.policyMu.Unlock()
			if !hydrated || !barrier.persisted || barrier.status != localappkernel.VerifiedPolicyBlocked || barrier.policyRevision != 2 {
				t.Fatalf("expected hydrated persisted policy_blocked rev=2 barrier after rev=%d, got hydrated=%v barrier=%+v", staleRev, hydrated, barrier)
			}

			blocked = nil
			err = coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
				bindCalled = true
				return nil
			})
			if !errors.As(err, &blocked) || blocked.Revision != 2 {
				t.Fatalf("WithInstalledLaunch after restart with stale allow rev=%d: err=%v, want PolicyBlockedError rev=2", staleRev, err)
			}
			if bindCalled {
				t.Fatalf("WithInstalledLaunch invoked bind on stale allow rev=%d", staleRev)
			}

			stored, getErr := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID)
			if getErr != nil || stored.Status != localappkernel.VerifiedPolicyBlocked || stored.PolicyRevision != 2 {
				t.Fatalf("DB policy corrupted after stale allow rev=%d: %+v err=%v", staleRev, stored, getErr)
			}
		}

		// Strictly higher-revision lift (rev=3 allowed) after restart MUST restore launch.
		coordinator, kernel = restartCoordinator()
		liftTime := clock.Advance(10 * time.Minute)
		transport.setKillSwitchState(false, 3, "")
		prepared := false
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			prepared = true
			return nil
		}); err != nil || !prepared {
			t.Fatalf("higher-rev lift rev=3 after restart failed: err=%v prepared=%v", err, prepared)
		}
		stored, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID)
		if err != nil || stored.Status != localappkernel.VerifiedPolicyAllowed || stored.PolicyRevision != 3 || !stored.VerifiedAt.Equal(liftTime) {
			t.Fatalf("DB policy after rev=3 lift = %+v err=%v", stored, err)
		}

		transport.setOffline(true)
		clock.Advance(48 * time.Hour)
		if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("local approval launch after rev=3 lift failed: %v", err)
		}
		waitBackgroundPolicyRefreshes(t, coordinator)
	})

	t.Run("row_absence_survives_clock_correction_and_restart_until_official_restore", func(t *testing.T) {
		ctx := context.Background()
		start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
		clock := newControllableTestClock(start)
		coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

		selector := resolvePolicyFixture(t, client)
		installed, err := coordinator.Install(ctx, selector)
		if err != nil {
			t.Fatal(err)
		}
		handle := installed.Registration.RegistrationHandle
		dataRoot := kernel.DataRoot()
		key := verifiedPolicyKey{
			appID:        installed.Release.AppID,
			releaseRef:   installed.Release.ReleaseRef,
			descriptorID: selector.DescriptorID(),
			targetID:     selector.TargetID(),
		}

		// The old approval was recorded before the host clock was corrected.
		absentAt := clock.Advance(-time.Hour)
		transport.setDelisted(true)
		// Trigger background refresh to observe row absence, then verify subsequent launches deny.
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil && !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
			t.Fatalf("initial launch triggering delisted background refresh: %v", err)
		}
		waitBackgroundPolicyRefreshes(t, coordinator)

		assertDenied := func() {
			t.Helper()
			for _, launch := range []func(context.Context, string, func(InstalledLaunch) error) error{
				coordinator.PrepareInstalledLaunch, coordinator.WithInstalledLaunch,
			} {
				if err := launch(ctx, handle, func(InstalledLaunch) error {
					t.Fatal("delisted App unexpectedly reached launch callback")
					return nil
				}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
					t.Fatalf("confirmed Registry absence returned %v, want ErrCatalogAppNotFound", err)
				}
			}
		}
		assertDenied()
		stored, err := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID)
		if err != nil || stored.Status != localappkernel.VerifiedPolicyRowAbsent || !stored.VerifiedAt.Equal(absentAt) {
			t.Fatalf("stored policy after clock correction and confirmed absence = %+v, err = %v", stored, err)
		}

		transport.setOffline(true)
		assertDenied()
		if err := coordinator.Close(); err != nil {
			t.Fatal(err)
		}
		if err := kernel.Close(); err != nil {
			t.Fatal(err)
		}
		clock.Advance(-time.Hour)
		kernel = reopenLaunchPolicyKernel(t, dataRoot, clock)
		coordinator = reopenLaunchPolicyCoordinator(t, publicappregistry.NewSignedClient(registrytest.PublicKey()), kernel, clock)
		assertDenied()

		transport.setDelisted(false)
		assertDenied()
		// Only a successfully verified official restore changes the outcome.
		transport.setOffline(false)
		if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("official online restore after row absence failed: %v", err)
		}
		transport.setOffline(true)
		clock.Advance(30 * 24 * time.Hour)
		if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("long offline launch after verified restoration failed: %v", err)
		}
		waitBackgroundPolicyRefreshes(t, coordinator)
		stored, err = kernel.PackageLifecycle().GetVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID)
		if err != nil || stored.Status != localappkernel.VerifiedPolicyAllowed {
			t.Fatalf("DB policy after restore = %+v err=%v", stored, err)
		}
	})
}

func TestVerifiedInstalledLaunchConcurrentBanBeforeFinalBindRejectsWithoutBind(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatal(err)
	}
	handle := installed.Registration.RegistrationHandle
	key := verifiedPolicyKey{
		appID:        installed.Release.AppID,
		releaseRef:   installed.Release.ReleaseRef,
		descriptorID: selector.DescriptorID(),
		targetID:     selector.TargetID(),
	}

	// 1. Concurrent kill-switch recorded while Prepare waits for final bind (launchMu).
	// Delete stored approval first so online check runs deterministically before launchMu.
	if err := kernel.PackageLifecycle().DeleteVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID); err != nil {
		t.Fatal(err)
	}
	reverifyAt := clock.Advance(10 * time.Minute)
	coordinator.launchMu.Lock()
	var bindCalled atomic.Bool
	launchDone := make(chan error, 1)
	go func() {
		launchDone <- coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			bindCalled.Store(true)
			return nil
		})
	}()

	deadline := time.Now().Add(5 * time.Second)
	for {
		rec, getErr := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID)
		if getErr == nil && rec.Status == localappkernel.VerifiedPolicyAllowed && rec.VerifiedAt.Equal(reverifyAt) {
			break
		}
		if time.Now().After(deadline) {
			coordinator.launchMu.Unlock()
			t.Fatalf("timed out waiting for online policy check to complete before final bind (last rec=%+v err=%v)", rec, getErr)
		}
		time.Sleep(5 * time.Millisecond)
	}

	clock.Advance(time.Minute)
	seq, obsAt := coordinator.BeginPolicyObservation()
	coordinator.observeTestKillSwitch(ctx, installed.Release.AppID, "kill-switch-during-verify", 2, strings.Repeat("f", 40), seq, obsAt)
	coordinator.launchMu.Unlock()

	err = <-launchDone
	var blocked *publicappregistry.PolicyBlockedError
	if !errors.As(err, &blocked) || blocked.Revision != 2 || blocked.Reason != "kill-switch-during-verify" {
		t.Fatalf("PrepareInstalledLaunch after concurrent ban = %v, want PolicyBlockedError rev=2", err)
	}
	if bindCalled.Load() {
		t.Fatal("final bind invoked callback despite concurrent kill-switch before launchMu")
	}

	// 2. Lift to rev=3, then verify a direct SQLite deny (no in-memory barrier) arriving
	// before final bind on a local-first launch also fails closed and hydrates the barrier.
	clock.Advance(time.Minute)
	transport.setKillSwitchState(false, 3, "")
	if err := coordinator.PrepareInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatalf("lift to rev=3 failed: %v", err)
	}
	carrierEntered := make(chan struct{}, 1)
	carrierRelease := make(chan struct{})
	var digest protectedlocal.Identifier
	digest[0] = 0x51
	carrier := protectedlocal.ManagedWebCarrier{
		ExecutablePath:   filepath.Join(kernel.DataRoot(), "Product", "0.3.0", "NimiAppHost"),
		ExecutableDigest: digest,
	}
	coordinator.SetManagedWebCarrierResolver(protectedlocal.ManagedWebCarrierResolverFunc(func(context.Context) (protectedlocal.ManagedWebCarrier, error) {
		select {
		case carrierEntered <- struct{}{}:
		default:
		}
		<-carrierRelease
		return carrier, nil
	}))

	bindCalled.Store(false)
	launchDone2 := make(chan error, 1)
	go func() {
		launchDone2 <- coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error {
			bindCalled.Store(true)
			return nil
		})
	}()
	select {
	case <-carrierEntered:
	case <-time.After(5 * time.Second):
		close(carrierRelease)
		t.Fatal("timed out waiting for local-first launch to reach carrier resolution")
	}
	banAt := clock.Advance(time.Minute)
	if _, err := kernel.PackageLifecycle().RecordVerifiedPolicy(ctx, localappkernel.VerifiedPolicyVerification{
		AppID:          key.appID,
		ReleaseRef:     key.releaseRef,
		DescriptorID:   key.descriptorID,
		TargetID:       key.targetID,
		Status:         localappkernel.VerifiedPolicyBlocked,
		PolicyReason:   "db-ban-before-bind",
		PolicyRevision: 4,
		VerifiedAt:     banAt,
		ObservedAt:     banAt,
	}); err != nil {
		close(carrierRelease)
		t.Fatal(err)
	}
	close(carrierRelease)

	err = <-launchDone2
	blocked = nil
	if !errors.As(err, &blocked) || blocked.Revision != 4 || blocked.Reason != "db-ban-before-bind" {
		t.Fatalf("WithInstalledLaunch after concurrent DB ban = %v, want PolicyBlockedError rev=4", err)
	}
	if bindCalled.Load() {
		t.Fatal("final bind invoked callback despite concurrent DB deny before launchMu")
	}
	coordinator.policyMu.Lock()
	hydratedBarrier, hasHydrated := coordinator.policyDenyBarriers[key]
	coordinator.policyMu.Unlock()
	if !hasHydrated || !hydratedBarrier.persisted || hydratedBarrier.policyRevision != 4 {
		t.Fatalf("expected final bind DB check to hydrate rev=4 barrier, got has=%v barrier=%+v", hasHydrated, hydratedBarrier)
	}
}

func TestVerifiedPolicyProbeBudgetLeavesOfflineHeadroom(t *testing.T) {
	cases := []struct {
		remaining time.Duration
		want      time.Duration
	}{
		{remaining: 0, want: 0},
		{remaining: -time.Second, want: 0},
		{remaining: 300 * time.Millisecond, want: 150 * time.Millisecond},
		{remaining: 3 * time.Second, want: 1500 * time.Millisecond},
		{remaining: 4 * time.Second, want: 2 * time.Second},
		{remaining: 6 * time.Second, want: 4 * time.Second},
		{remaining: 12 * time.Second, want: 10 * time.Second},
		{remaining: 15 * time.Second, want: 10 * time.Second},
	}
	for _, tc := range cases {
		got := verifiedPolicyProbeBudget(tc.remaining)
		if got != tc.want {
			t.Fatalf("verifiedPolicyProbeBudget(%v) = %v, want %v", tc.remaining, got, tc.want)
		}
		if tc.remaining > 0 && got >= tc.remaining {
			t.Fatalf("verifiedPolicyProbeBudget(%v) = %v did not leave headroom", tc.remaining, got)
		}
	}
}

func TestVerifiedInstalledLaunchStalledRegistryUnderDeadlinePreservesFailClosedBoundaries(t *testing.T) {
	ctx := context.Background()
	start := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	clock := newControllableTestClock(start)
	coordinator, client, kernel, transport := newInstalledLaunchPolicyFixture(t, clock)

	selector := resolvePolicyFixture(t, client)
	installed, err := coordinator.Install(ctx, selector)
	if err != nil {
		t.Fatalf("install verified app: %v", err)
	}
	handle := installed.Registration.RegistrationHandle
	clock.Advance(2 * time.Hour)

	var probeEntered chan struct{}
	var probeEnteredMu sync.Mutex
	var lastProbeDeadline atomic.Int64
	stallHook := func(request *http.Request) (*http.Response, error, bool) {
		if dl, ok := request.Context().Deadline(); ok {
			lastProbeDeadline.Store(dl.UnixNano())
		} else {
			lastProbeDeadline.Store(0)
		}
		probeEnteredMu.Lock()
		ch := probeEntered
		probeEnteredMu.Unlock()
		if ch != nil {
			select {
			case ch <- struct{}{}:
			default:
			}
		}
		<-request.Context().Done()
		return nil, request.Context().Err(), true
	}

	// 1. Known persisted bans (policy_blocked and row_absent) MUST still fail closed under a stalled Registry
	// before exhausting the caller's deadline, with a bounded probe deadline.
	t.Run("known_bans_under_stalled_registry_fail_closed", func(t *testing.T) {
		clock.Advance(time.Hour)
		transport.setKillSwitchState(true, 2, "stalled-ban-check")
		seq, obsAt := coordinator.BeginPolicyObservation()
		coordinator.observeTestKillSwitch(ctx, installed.Release.AppID, "stalled-ban-check", 2, transport.currentRevision(), seq, obsAt)

		transport.setBeforeRoundTrip(stallHook)
		parentCtx, parentCancel := context.WithTimeout(ctx, 400*time.Millisecond)
		defer parentCancel()
		parentDeadline, _ := parentCtx.Deadline()
		var blocked *publicappregistry.PolicyBlockedError
		if err := coordinator.WithInstalledLaunch(parentCtx, handle, func(InstalledLaunch) error {
			t.Fatal("known kill-switch bypassed under stalled Registry")
			return nil
		}); !errors.As(err, &blocked) || blocked.Revision != 2 {
			t.Fatalf("stalled Registry with known kill-switch = %v, want PolicyBlockedError rev=2", err)
		}
		probeDL := time.Unix(0, lastProbeDeadline.Load())
		if !probeDL.Before(parentDeadline) {
			t.Fatalf("probe deadline %v was not strictly shorter than parent deadline %v", probeDL, parentDeadline)
		}

		// Explicit parent cancellation during synchronous revalidation fails closed with context.Canceled.
		entered := make(chan struct{}, 1)
		probeEnteredMu.Lock()
		probeEntered = entered
		probeEnteredMu.Unlock()
		defer func() {
			probeEnteredMu.Lock()
			probeEntered = nil
			probeEnteredMu.Unlock()
		}()
		cancelCtx, cancelParent := context.WithTimeout(ctx, 2*time.Second)
		defer cancelParent()
		errCh := make(chan error, 1)
		go func() {
			errCh <- coordinator.WithInstalledLaunch(cancelCtx, handle, func(InstalledLaunch) error { return nil })
		}()
		select {
		case <-entered:
		case <-time.After(time.Second):
			t.Fatal("stalled Registry probe did not start")
		}
		cancelParent()
		if runErr := <-errCh; !errors.Is(runErr, context.Canceled) {
			t.Fatalf("explicit parent cancellation error = %v, want context.Canceled", runErr)
		}

		// Lift the explicit block, then test standalone row_absent under stalled Registry.
		transport.setBeforeRoundTrip(nil)
		clock.Advance(time.Hour)
		transport.setKillSwitchState(false, 3, "")
		if err := coordinator.WithInstalledLaunch(ctx, handle, func(InstalledLaunch) error { return nil }); err != nil {
			t.Fatalf("lift prior kill-switch: %v", err)
		}
		key := verifiedPolicyKey{
			appID:        installed.Release.AppID,
			releaseRef:   installed.Release.ReleaseRef,
			descriptorID: selector.DescriptorID(),
			targetID:     selector.TargetID(),
		}
		seq2, obsAt2 := coordinator.BeginPolicyObservation()
		coordinator.recordObservedPolicyDeny(ctx, key, localappkernel.VerifiedPolicyRowAbsent, "", 0, "", seq2, obsAt2)

		transport.setBeforeRoundTrip(stallHook)
		parentCtx2, parentCancel2 := context.WithTimeout(ctx, 400*time.Millisecond)
		defer parentCancel2()
		if err := coordinator.WithInstalledLaunch(parentCtx2, handle, func(InstalledLaunch) error {
			t.Fatal("known row_absent bypassed under stalled Registry")
			return nil
		}); !errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
			t.Fatalf("stalled Registry with known row_absent = %v, want ErrCatalogAppNotFound", err)
		}

		// Missing prior approval under stalled Registry fails closed with ErrRegistryUnavailable.
		if err := kernel.PackageLifecycle().DeleteVerifiedPolicy(ctx, key.appID, key.releaseRef, key.descriptorID, key.targetID); err != nil {
			t.Fatal(err)
		}
		coordinator.clearVerifiedPolicyStateForRelease(key.appID, key.releaseRef)
		parentCtx3, parentCancel3 := context.WithTimeout(ctx, 400*time.Millisecond)
		defer parentCancel3()
		if err := coordinator.WithInstalledLaunch(parentCtx3, handle, func(InstalledLaunch) error {
			t.Fatal("missing approval bypassed under stalled Registry")
			return nil
		}); !errors.Is(err, publicappregistry.ErrRegistryUnavailable) {
			t.Fatalf("stalled Registry with missing approval = %v, want ErrRegistryUnavailable", err)
		}
	})
}

// observeTestKillSwitch records a kill-switch observed during a live
// catalog fetch through the same monotonic sequence and fail-closed deny
// barrier used by installed-App launch revalidation.
func (coordinator *Coordinator) observeTestKillSwitch(
	ctx context.Context,
	appID string,
	reason string,
	policyRevision uint64,
	registryRevision string,
	observedSeq uint64,
	observedAt time.Time,
) {
	if coordinator == nil || coordinator.lifecycle == nil || strings.TrimSpace(appID) == "" {
		return
	}
	persistCtx := context.WithoutCancel(ctx)
	release, err := coordinator.lifecycle.GetCommittedRelease(persistCtx, appID, localappkernel.SourceClassVerified)
	if err != nil {
		return
	}
	installedSelector, err := publicSelector(release.ReleaseRef)
	if err != nil {
		return
	}
	key := verifiedPolicyKey{
		appID:        release.AppID,
		releaseRef:   release.ReleaseRef,
		descriptorID: installedSelector.DescriptorID(),
		targetID:     installedSelector.TargetID(),
	}
	coordinator.recordObservedPolicyDeny(
		persistCtx,
		key,
		localappkernel.VerifiedPolicyBlocked,
		reason,
		policyRevision,
		registryRevision,
		observedSeq,
		observedAt,
	)
}
