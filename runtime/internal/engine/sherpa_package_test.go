package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func testSherpaUpstreamPaths(t *testing.T) (string, string) {
	t.Helper()
	tarBz2 := strings.TrimSpace(os.Getenv("NIMI_LIVE_SHERPA_ARCHIVE_PATH"))
	if tarBz2 == "" {
		t.Skip("live fixture env NIMI_LIVE_SHERPA_ARCHIVE_PATH is unset")
	}
	if _, err := os.Stat(tarBz2); err != nil {
		t.Skipf("upstream sherpa archive absent at %s: %v", tarBz2, err)
	}
	ortWhl := strings.TrimSpace(os.Getenv("NIMI_LIVE_ORT_WHEEL_PATH"))
	if ortWhl == "" {
		t.Skip("live fixture env NIMI_LIVE_ORT_WHEEL_PATH is unset")
	}
	if _, err := os.Stat(ortWhl); err != nil {
		t.Skipf("upstream ORT wheel absent at %s: %v", ortWhl, err)
	}
	return tarBz2, ortWhl
}

func TestSherpaPackagePublicBoundaryAndIdentity(t *testing.T) {
	if _, err := parseEngineKind("sherpa-onnx"); err == nil {
		t.Fatal("parseEngineKind must reject Runtime-private supervised engine sherpa-onnx")
	}
	cfg, err := resolveEngineBinaryDependencyConfig("sherpa-onnx", "")
	if err != nil {
		t.Fatalf("resolveEngineBinaryDependencyConfig(sherpa-onnx): %v", err)
	}
	if cfg.Kind != EngineSherpaONNX || cfg.Version != SherpaPackageVersion {
		t.Fatalf("resolved config = %+v, want kind=%s version=%s", cfg, EngineSherpaONNX, SherpaPackageVersion)
	}

	winIdentity, err := SherpaPackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatalf("SherpaPackageForPlatform(windows/amd64): %v", err)
	}
	if winIdentity.PairedORTVersion != "1.31.0" || winIdentity.PrimaryLibraryName != "sherpa-onnx-c-api.dll" || winIdentity.PairedORTName != "onnxruntime.dll" {
		t.Fatalf("unexpected windows/amd64 identity: %+v", winIdentity)
	}
	if len(winIdentity.PinnedFileBytes) != len(winIdentity.AdmittedFiles) {
		t.Fatalf("windows/amd64 PinnedFileBytes count = %d, want %d", len(winIdentity.PinnedFileBytes), len(winIdentity.AdmittedFiles))
	}

	macIdentity, err := SherpaPackageForPlatform("darwin/arm64")
	if err != nil {
		t.Fatalf("SherpaPackageForPlatform(darwin/arm64): %v", err)
	}
	if macIdentity.PairedORTVersion != "1.31.0" || macIdentity.PrimaryLibraryName != "libsherpa-onnx-c-api.dylib" || macIdentity.PairedORTName != "libonnxruntime.dylib" {
		t.Fatalf("unexpected darwin/arm64 identity: %+v", macIdentity)
	}
	if macIdentity.ORTArchiveSHA256 != ONNXRuntimeDarwinArchiveSHA256 || macIdentity.PinnedFileSHA256[macIdentity.PairedORTName] != ONNXRuntimeDarwinLibrarySHA256 {
		t.Fatalf("darwin/arm64 paired ORT identity drifted from pinned ORT wheel: %+v", macIdentity)
	}
	if len(macIdentity.PinnedFileBytes) != len(macIdentity.AdmittedFiles) {
		t.Fatalf("darwin/arm64 PinnedFileBytes count = %d, want %d", len(macIdentity.PinnedFileBytes), len(macIdentity.AdmittedFiles))
	}
	if SherpaPackageCompositeDigest(winIdentity) == SherpaPackageCompositeDigest(macIdentity) {
		t.Fatal("windows/amd64 and darwin/arm64 composite digests must be distinct")
	}

	if _, err := SherpaPackageForPlatform("linux/amd64"); err == nil {
		t.Fatal("expected unsupported error for linux/amd64")
	}
	sum := sha256.Sum256(embeddedSherpaV1138License)
	if !strings.EqualFold(hex.EncodeToString(sum[:]), SherpaUpstreamLicenseSHA256) {
		t.Fatalf("embedded LICENSE digest mismatch: got %x want %s", sum, SherpaUpstreamLicenseSHA256)
	}
}

func TestSherpaPackageHotPathFastStatVsStrongBoundaryVerification(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}

	// Build a synthetic package directory whose files have the exact pinned byte sizes
	// (but synthetic contents, not matching pinned SHA-256).
	root := t.TempDir()
	baseDir := filepath.Join(root, "environments")
	pkgDir := engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range identity.AdmittedFiles {
		size := identity.PinnedFileBytes[name]
		f, err := os.Create(filepath.Join(pkgDir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := f.Truncate(size); err != nil {
			_ = f.Close()
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}

	reg, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	primaryPath := filepath.Join(pkgDir, identity.PrimaryLibraryName)
	recordedIdentities := make(map[string]SherpaFileIdentity, len(identity.AdmittedFiles))
	for _, name := range identity.AdmittedFiles {
		id, idErr := sherpaFileIdentityOf(filepath.Join(pkgDir, name))
		if idErr != nil {
			t.Fatalf("sherpaFileIdentityOf(%s): %v", name, idErr)
		}
		recordedIdentities[name] = id
	}
	if err := reg.Put(&RegistryEntry{
		Engine:               EngineSherpaONNX,
		Version:              SherpaPackageVersion,
		BinaryPath:           primaryPath,
		SHA256:               identity.ArchiveSHA256,
		BinarySHA256:         identity.PinnedFileSHA256[identity.PrimaryLibraryName],
		SherpaFileSHA256:     identity.PinnedFileSHA256,
		SherpaFileIdentities: recordedIdentities,
		Platform:             identity.Platform,
		AssetName:            identity.AssetName,
		AcceleratorPlane:     identity.AcceleratorPlane,
	}); err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{baseDir: baseDir, registry: reg}

	// Hot path (RequireEngineBinaryDependency & VerifySherpaONNXPackageRootFast) uses fast
	// stat/file-identity checks without re-hashing all 6 files on every inference call.
	if err := VerifySherpaONNXPackageRootFast(pkgDir); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRootFast: %v", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err != nil {
		t.Fatalf("RequireEngineBinaryDependency (hot path): %v", err)
	}

	// Strong verification boundaries (VerifySherpaONNXPackageRoot & CheckSync) MUST still
	// hash all files and catch same-size content tamper.
	if err := VerifySherpaONNXPackageRoot(pkgDir); err == nil {
		t.Fatal("VerifySherpaONNXPackageRoot must fail on synthetic content via strong SHA-256")
	}
	if _, err := mgr.checkSyncSherpaONNXRelease(reg.Get(EngineSherpaONNX, SherpaPackageVersion)); err == nil {
		t.Fatal("checkSyncSherpaONNXRelease must fail on synthetic content via strong SHA-256")
	}

	// Equal-size replacement with identical backdated mtime (new inode / file identity)
	// must immediately trigger file-identity mismatch and fail closed on the hot path.
	noticePath := filepath.Join(pkgDir, "NOTICE.txt")
	origInfo, err := os.Lstat(noticePath)
	if err != nil {
		t.Fatal(err)
	}
	replacementTmp := filepath.Join(t.TempDir(), "NOTICE.txt")
	if err := os.WriteFile(replacementTmp, make([]byte, origInfo.Size()), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(replacementTmp, origInfo.ModTime(), origInfo.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacementTmp, noticePath); err != nil {
		t.Fatal(err)
	}
	if _, err := verifySherpaONNXRecordedFilesFast(reg.Get(EngineSherpaONNX, SherpaPackageVersion), identity); !errors.Is(err, errSherpaFileIdentityMismatch) {
		t.Fatalf("equal-size replacement fast check err = %v, want errSherpaFileIdentityMismatch", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("RequireEngineBinaryDependency must fail closed on equal-size file replacement")
	}

	// Refresh snapshot for noticePath, then verify in-place mtime change also fails closed.
	newNoticeID, err := sherpaFileIdentityOf(noticePath)
	if err != nil {
		t.Fatal(err)
	}
	recordedIdentities["NOTICE.txt"] = newNoticeID
	entry := reg.Get(EngineSherpaONNX, SherpaPackageVersion)
	entry.SherpaFileIdentities = recordedIdentities
	if err := reg.Put(entry); err != nil {
		t.Fatal(err)
	}
	shifted := origInfo.ModTime().Add(2 * time.Second)
	if err := os.Chtimes(noticePath, shifted, shifted); err != nil {
		t.Fatal(err)
	}
	if _, err := verifySherpaONNXRecordedFilesFast(reg.Get(EngineSherpaONNX, SherpaPackageVersion), identity); !errors.Is(err, errSherpaFileIdentityMismatch) {
		t.Fatalf("mtime-mutated fast check err = %v, want errSherpaFileIdentityMismatch", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("RequireEngineBinaryDependency must fail closed on mtime mutation")
	}

	// Legacy registry entry without SherpaFileIdentities must fall back to strong SHA-256
	// and fail closed on synthetic non-matching bytes.
	legacyEntry := reg.Get(EngineSherpaONNX, SherpaPackageVersion)
	legacyEntry.SherpaFileIdentities = nil
	if err := reg.Put(legacyEntry); err != nil {
		t.Fatal(err)
	}
	if _, err := verifySherpaONNXRecordedFilesFast(reg.Get(EngineSherpaONNX, SherpaPackageVersion), identity); !errors.Is(err, errSherpaFileIdentityMissing) {
		t.Fatalf("legacy entry fast check err = %v, want errSherpaFileIdentityMissing", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("legacy entry without file identity must fail closed on synthetic content via strong SHA-256")
	}

	// Stray file must fail fast hot-path check too.
	stray := filepath.Join(pkgDir, "unexpected.dylib")
	if err := os.WriteFile(stray, []byte("stray"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRootFast(pkgDir); err == nil {
		t.Fatal("VerifySherpaONNXPackageRootFast must reject stray unadmitted file")
	}
	if err := os.Remove(stray); err != nil {
		t.Fatal(err)
	}

	// Size-altering tamper must fail fast hot-path check too.
	ortPath := filepath.Join(pkgDir, identity.PairedORTName)
	if err := os.WriteFile(ortPath, []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRootFast(pkgDir); err == nil {
		t.Fatal("VerifySherpaONNXPackageRootFast must reject size-tampered paired ORT library")
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("RequireEngineBinaryDependency must reject size-tampered paired ORT library")
	}
}

func TestSherpaPackageLegacyBackfillAndIdentityRefresh(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	baseIdentity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}

	root := t.TempDir()
	baseDir := filepath.Join(root, "environments")
	pkgDir := engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// Build deterministic small files with real matching SHA-256 digests so strong verification
	// and legacy backfill can be exercised without large external archive fixtures.
	identity := baseIdentity
	identity.PinnedFileSHA256 = make(map[string]string, len(baseIdentity.AdmittedFiles))
	identity.PinnedFileBytes = make(map[string]int64, len(baseIdentity.AdmittedFiles))
	for _, name := range identity.AdmittedFiles {
		payload := []byte("verified-sherpa-artifact:" + name)
		if err := os.WriteFile(filepath.Join(pkgDir, name), payload, 0o644); err != nil {
			t.Fatal(err)
		}
		identity.PinnedFileSHA256[name] = sherpaSHA256Hex(payload)
		identity.PinnedFileBytes[name] = int64(len(payload))
	}

	reg, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	primaryPath := filepath.Join(pkgDir, identity.PrimaryLibraryName)
	if err := reg.Put(&RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          SherpaPackageVersion,
		BinaryPath:       primaryPath,
		SHA256:           identity.ArchiveSHA256,
		BinarySHA256:     identity.PinnedFileSHA256[identity.PrimaryLibraryName],
		SherpaFileSHA256: identity.PinnedFileSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
	}); err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{baseDir: baseDir, registry: reg}

	// 1. Legacy entry (no saved SherpaFileIdentities) runs strong SHA-256 once and backfills registry.json.
	if _, err := mgr.sherpaONNXStatusFromRegistryEntryForIdentity(reg.Get(EngineSherpaONNX, SherpaPackageVersion), identity, false); err != nil {
		t.Fatalf("legacy backfill verification failed: %v", err)
	}
	reloaded, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatalf("reload registry: %v", err)
	}
	saved := reloaded.Get(EngineSherpaONNX, SherpaPackageVersion)
	if saved == nil || !hasCompleteSherpaFileIdentities(saved.SherpaFileIdentities, identity.AdmittedFiles) {
		t.Fatalf("backfilled SherpaFileIdentities missing after reload: %+v", saved)
	}
	if _, err := verifySherpaONNXRecordedFilesFast(saved, identity); err != nil {
		t.Fatalf("fast check after backfill failed: %v", err)
	}

	// 2. Equal-size tamper with backdated identical mtime triggers mismatch and fails closed.
	ortPath := filepath.Join(pkgDir, identity.PairedORTName)
	origPayload := []byte("verified-sherpa-artifact:" + identity.PairedORTName)
	origInfo, err := os.Lstat(ortPath)
	if err != nil {
		t.Fatal(err)
	}
	tampered := append([]byte(nil), origPayload...)
	tampered[0] ^= 0xff
	tamperTmp := filepath.Join(t.TempDir(), identity.PairedORTName)
	if err := os.WriteFile(tamperTmp, tampered, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(tamperTmp, origInfo.ModTime(), origInfo.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tamperTmp, ortPath); err != nil {
		t.Fatal(err)
	}
	if _, err := verifySherpaONNXRecordedFilesFast(saved, identity); !errors.Is(err, errSherpaFileIdentityMismatch) {
		t.Fatalf("equal-size tamper fast check err = %v, want errSherpaFileIdentityMismatch", err)
	}
	mgrReloaded := &Manager{baseDir: baseDir, registry: reloaded}
	if _, err := mgrReloaded.sherpaONNXStatusFromRegistryEntryForIdentity(saved, identity, false); err == nil {
		t.Fatal("equal-size tamper must fail closed during re-verification")
	}

	// 3. Restoring authentic equal-size bytes (new inode) re-verifies strong SHA-256 and refreshes saved identity.
	restoreTmp := filepath.Join(t.TempDir(), identity.PairedORTName)
	if err := os.WriteFile(restoreTmp, origPayload, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(restoreTmp, ortPath); err != nil {
		t.Fatal(err)
	}
	if _, err := mgrReloaded.sherpaONNXStatusFromRegistryEntryForIdentity(saved, identity, false); err != nil {
		t.Fatalf("authentic file identity refresh failed: %v", err)
	}
	refreshed := reloaded.Get(EngineSherpaONNX, SherpaPackageVersion)
	if refreshed.SherpaFileIdentities[identity.PairedORTName].FileIdentity == saved.SherpaFileIdentities[identity.PairedORTName].FileIdentity {
		t.Fatal("expected refreshed SherpaFileIdentities to record the new file identity")
	}
	if _, err := verifySherpaONNXRecordedFilesFast(refreshed, identity); err != nil {
		t.Fatalf("fast check after refresh failed: %v", err)
	}
}

func TestSherpaPackageBundledMacOSSelectionAndVerification(t *testing.T) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		t.Skip("bundled macOS Sherpa selection applies to darwin/arm64")
	}
	identity, err := SherpaPackageForPlatform("darwin/arm64")
	if err != nil {
		t.Fatal(err)
	}

	root := t.TempDir()
	bundledDir := filepath.Join(root, "Nimi.app", "Contents", "Frameworks", "sherpa-onnx")
	if err := os.MkdirAll(bundledDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Signed dylibs have different bytes and sizes than raw unsigned upstream dylibs.
	signedPrimary := filepath.Join(bundledDir, identity.PrimaryLibraryName)
	signedORT := filepath.Join(bundledDir, identity.PairedORTName)
	if err := os.WriteFile(signedPrimary, []byte("developer-id-signed-sherpa-dylib-bytes"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(signedORT, []byte("developer-id-signed-paired-ort-dylib-bytes"), 0o755); err != nil {
		t.Fatal(err)
	}

	baseDir := filepath.Join(root, "environments")
	reg, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{baseDir: baseDir, registry: reg}

	verifyCalls := 0
	bundled := sherpaBundledAccess{
		dir: bundledDir,
		verify: func() error {
			verifyCalls++
			return nil
		},
	}

	// 1. Ensure selects bundled dir directly without downloading into managed environments.
	status, err := mgr.ensureSherpaONNXBinaryDependencyWithBundled(context.Background(), DefaultSherpaONNXConfig(), bundled)
	if err != nil {
		t.Fatalf("ensureSherpaONNXBinaryDependencyWithBundled: %v", err)
	}
	if status.BinaryPath != signedPrimary || status.SHA256 != identity.ArchiveSHA256 || status.Platform != "darwin/arm64" {
		t.Fatalf("unexpected bundled ensure status: %+v", status)
	}
	if _, statErr := os.Stat(engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)); !os.IsNotExist(statErr) {
		t.Fatalf("bundled Ensure must not materialize managed sherpa-onnx directory: %v", statErr)
	}

	// 2. Require selects bundled dir without requiring a managed registry entry.
	resolvedCfg, err := mgr.requireSherpaONNXBinaryDependencyWithBundled(DefaultSherpaONNXConfig(), bundled)
	if err != nil {
		t.Fatalf("requireSherpaONNXBinaryDependencyWithBundled: %v", err)
	}
	if resolvedCfg.BinaryPath != signedPrimary {
		t.Fatalf("resolved BinaryPath = %q, want %q", resolvedCfg.BinaryPath, signedPrimary)
	}

	// 3. CheckSync validates bundled signatures and reports retirement strictly by version.
	retiredCurrent, err := mgr.checkSyncSherpaONNXReleaseWithBundled(&RegistryEntry{Engine: EngineSherpaONNX, Version: SherpaPackageVersion}, bundled)
	if err != nil || retiredCurrent {
		t.Fatalf("checkSync current bundled = (retired=%v, err=%v), want (false, nil)", retiredCurrent, err)
	}
	retiredOld, err := mgr.checkSyncSherpaONNXReleaseWithBundled(&RegistryEntry{Engine: EngineSherpaONNX, Version: "1.13.0"}, bundled)
	if err != nil || !retiredOld {
		t.Fatalf("checkSync retired bundled = (retired=%v, err=%v), want (true, nil)", retiredOld, err)
	}

	// 4. Captured package root verification accepts bundledDir (fast & strong) and rejects external dirs.
	if err := verifySherpaONNXPackageRootWithBundled(bundledDir, bundled, false); err != nil {
		t.Fatalf("verifySherpaONNXPackageRootWithBundled(fast): %v", err)
	}
	if err := verifySherpaONNXPackageRootWithBundled(bundledDir, bundled, true); err != nil {
		t.Fatalf("verifySherpaONNXPackageRootWithBundled(strong): %v", err)
	}
	if verifyCalls != 6 {
		t.Fatalf("expected 6 Developer ID signature verification calls, got %d", verifyCalls)
	}
	externalDir := t.TempDir()
	if err := verifySherpaONNXPackageRootWithBundled(externalDir, bundled, false); err == nil {
		t.Fatal("verifySherpaONNXPackageRootWithBundled must reject external directory in bundled mode")
	}

	// 5. Signature failure must fail closed everywhere.
	badSig := sherpaBundledAccess{
		dir:    bundledDir,
		verify: func() error { return errors.New("signature verification failed") },
	}
	if _, err := mgr.ensureSherpaONNXBinaryDependencyWithBundled(context.Background(), DefaultSherpaONNXConfig(), badSig); err == nil {
		t.Fatal("bundled ensure must fail closed on signature failure")
	}
	if _, err := mgr.requireSherpaONNXBinaryDependencyWithBundled(DefaultSherpaONNXConfig(), badSig); err == nil {
		t.Fatal("bundled require must fail closed on signature failure")
	}
	if err := verifySherpaONNXPackageRootWithBundled(bundledDir, badSig, false); err == nil {
		t.Fatal("bundled root verification must fail closed on signature failure")
	}

	// 6. Unadmitted stray file in bundled dir must fail closed before trusting signatures.
	stray := filepath.Join(bundledDir, "rogue.dylib")
	if err := os.WriteFile(stray, []byte("rogue"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := verifySherpaONNXPackageRootWithBundled(bundledDir, bundled, false); err == nil {
		t.Fatal("bundled directory with stray file must fail closed")
	}
	if err := os.Remove(stray); err != nil {
		t.Fatal(err)
	}

	// 7. Symlink replacing bundled dylib must fail closed.
	target := filepath.Join(t.TempDir(), "real.dylib")
	if err := os.WriteFile(target, []byte("outside"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(signedORT); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, signedORT); err != nil {
		t.Fatal(err)
	}
	if err := verifySherpaONNXPackageRootWithBundled(bundledDir, bundled, false); err == nil {
		t.Fatal("bundled directory with symlinked dylib must fail closed")
	}
}

func TestSherpaPackagePromoteVerifyCheckSyncAndTamper(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	sherpaTarBz2, ortWhl := testSherpaUpstreamPaths(t)

	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyTestFile(t, sherpaTarBz2, filepath.Join(archivesDir, identity.ArchiveSHA256))
	copyTestFile(t, ortWhl, filepath.Join(archivesDir, identity.ORTArchiveSHA256))

	mgr, err := NewManager(slog.New(slog.NewTextHandler(io.Discard, nil)), ManagedRoots{
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	adapter := NewServiceAdapter(mgr)

	// Read-only Require before materialization must fail closed.
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("expected RequireEngineBinaryDependency to fail before materialization")
	}

	status, err := adapter.EnsureEngineBinaryDependency(context.Background(), "sherpa-onnx", SherpaPackageVersion)
	if err != nil {
		t.Fatalf("EnsureEngineBinaryDependency(sherpa-onnx): %v", err)
	}
	if status.Engine != string(EngineSherpaONNX) || status.Version != SherpaPackageVersion {
		t.Fatalf("unexpected status: %+v", status)
	}
	if !strings.EqualFold(status.SHA256, identity.ArchiveSHA256) {
		t.Fatalf("status SHA256 = %q, want %q", status.SHA256, identity.ArchiveSHA256)
	}
	for _, consumed := range []string{identity.ArchiveSHA256, identity.ORTArchiveSHA256} {
		if _, err := os.Lstat(filepath.Join(archivesDir, consumed)); !os.IsNotExist(err) {
			t.Fatalf("consumed sherpa release archive %s was not reclaimed after promotion: %v", consumed, err)
		}
	}
	pkgRoot := filepath.Dir(status.BinaryPath)
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRoot: %v", err)
	}
	if err := VerifySherpaONNXPackageRootFast(pkgRoot); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRootFast: %v", err)
	}
	if err := adapter.VerifyEngineBinaryDependency("sherpa-onnx", SherpaPackageVersion, status.BinaryPath); err != nil {
		t.Fatalf("VerifyEngineBinaryDependency: %v", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err != nil {
		t.Fatalf("RequireEngineBinaryDependency after promote: %v", err)
	}

	// Verify exact promoted files and zero stray files.
	entries, err := os.ReadDir(pkgRoot)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != len(identity.AdmittedFiles) {
		t.Fatalf("promoted entry count = %d, want %d", len(entries), len(identity.AdmittedFiles))
	}

	// Verify CheckSync claims sherpa-onnx and reports available.
	results := mgr.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	foundPackage := false
	for _, r := range results {
		if r.Kind == "engine_package" && r.Reference == "sherpa-onnx/"+SherpaPackageVersion {
			foundPackage = true
			if r.Status != "available" || r.Reason != "ENGINE_REGISTRY_ENTRY_VERIFIED" {
				t.Fatalf("unexpected CheckSync sherpa result: %+v", r)
			}
		}
		if r.Reason == "OWNER_MATERIAL_UNRECOGNIZED" && strings.Contains(r.Locator, "sherpa-onnx") {
			t.Fatalf("sherpa-onnx directory flagged as unclaimed: %+v", r)
		}
	}
	if !foundPackage {
		t.Fatalf("CheckSyncManagedEnvironment omitted sherpa-onnx package result: %+v", results)
	}

	// Adding an unadmitted file must fail verification.
	stray := filepath.Join(pkgRoot, "onnxruntime_pybind11_state.pyd")
	if err := os.WriteFile(stray, []byte("unadmitted"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err == nil {
		t.Fatal("expected stray unadmitted file to fail VerifySherpaONNXPackageRoot")
	}
	if err := VerifySherpaONNXPackageRootFast(pkgRoot); err == nil {
		t.Fatal("expected stray unadmitted file to fail VerifySherpaONNXPackageRootFast")
	}
	if err := os.Remove(stray); err != nil {
		t.Fatal(err)
	}

	// Tampering with isolated paired ORT library must fail closed everywhere.
	ortPath := filepath.Join(pkgRoot, identity.PairedORTName)
	if err := os.WriteFile(ortPath, []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err == nil {
		t.Fatal("expected tampered paired ORT library to fail VerifySherpaONNXPackageRoot")
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("expected tampered paired ORT library to fail RequireEngineBinaryDependency")
	}
}

func TestSherpaPackageCheckSyncRetiredVersion(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	root := t.TempDir()
	primaryPath := filepath.Join(root, identity.PrimaryLibraryName)
	ortPath := filepath.Join(root, identity.PairedORTName)
	if err := os.WriteFile(primaryPath, []byte("old-sherpa"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ortPath, []byte("old-ort"), 0o600); err != nil {
		t.Fatal(err)
	}
	digests, err := sherpaPackageFilesSHA256(root, []string{identity.PrimaryLibraryName, identity.PairedORTName})
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          "1.13.0",
		BinaryPath:       primaryPath,
		SHA256:           strings.Repeat("a", 64),
		BinarySHA256:     digests[identity.PrimaryLibraryName],
		SherpaFileSHA256: digests,
		Platform:         identity.Platform,
		AssetName:        "sherpa-onnx-v1.13.0-retired.tar.bz2",
		AcceleratorPlane: "cpu",
	}
	mgr := &Manager{}
	retired, err := mgr.checkSyncEngineRelease(entry)
	if err != nil || !retired {
		t.Fatalf("checkSyncEngineRelease(retired 1.13.0) = retired:%v err:%v, want retired:true err:nil", retired, err)
	}
}

func TestSherpaPackageRetirePrivateNativeVersion(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	root := t.TempDir()
	baseDir := filepath.Join(root, "environments")
	oldDir := engineVersionDir(baseDir, EngineSherpaONNX, "1.13.0")
	curDir := engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)
	for _, dir := range []string{oldDir, curDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, identity.PrimaryLibraryName), []byte("stub"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	reg, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, ver := range []string{"1.13.0", SherpaPackageVersion} {
		if err := reg.Put(&RegistryEntry{
			Engine:     EngineSherpaONNX,
			Version:    ver,
			BinaryPath: filepath.Join(engineVersionDir(baseDir, EngineSherpaONNX, ver), identity.PrimaryLibraryName),
			Platform:   identity.Platform,
		}); err != nil {
			t.Fatal(err)
		}
	}
	mgr := &Manager{
		baseDir:                  baseDir,
		depsDir:                  filepath.Join(root, "dependencies"),
		fixedService:             true,
		registry:                 reg,
		managedImageBackendsPath: filepath.Join(baseDir, "managed-image-backends"),
	}
	if err := mgr.retirePrivateNativeVersions(); err != nil {
		t.Fatalf("retirePrivateNativeVersions: %v", err)
	}
	if reg.Get(EngineSherpaONNX, "1.13.0") != nil {
		t.Fatal("superseded sherpa-onnx/1.13.0 registry entry was not retired")
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("superseded sherpa-onnx/1.13.0 directory still exists: %v", err)
	}
	if reg.Get(EngineSherpaONNX, SherpaPackageVersion) == nil {
		t.Fatal("current sherpa-onnx registry entry was unexpectedly removed")
	}
}

func copyTestFile(t *testing.T, src, dst string) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = in.Close() }()
	out, err := os.Create(dst)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}
