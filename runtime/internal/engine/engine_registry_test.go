package engine

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeFakeArchiveAsset(t *testing.T, assetName string, binaryName string, binaryContents []byte) []byte {
	t.Helper()

	switch {
	case strings.HasSuffix(assetName, ".tar.gz"), strings.HasSuffix(assetName, ".tgz"):
		var buffer bytes.Buffer
		gzipWriter := gzip.NewWriter(&buffer)
		tarWriter := tar.NewWriter(gzipWriter)
		header := &tar.Header{
			Name: "bin/" + binaryName,
			Mode: 0o755,
			Size: int64(len(binaryContents)),
		}
		if err := tarWriter.WriteHeader(header); err != nil {
			t.Fatalf("write tar header: %v", err)
		}
		if _, err := tarWriter.Write(binaryContents); err != nil {
			t.Fatalf("write tar contents: %v", err)
		}
		if err := tarWriter.Close(); err != nil {
			t.Fatalf("close tar writer: %v", err)
		}
		if err := gzipWriter.Close(); err != nil {
			t.Fatalf("close gzip writer: %v", err)
		}
		return buffer.Bytes()
	case strings.HasSuffix(assetName, ".zip"):
		var buffer bytes.Buffer
		zipWriter := zip.NewWriter(&buffer)
		entry, err := zipWriter.Create("bin/" + binaryName)
		if err != nil {
			t.Fatalf("create zip entry: %v", err)
		}
		if _, err := entry.Write(binaryContents); err != nil {
			t.Fatalf("write zip contents: %v", err)
		}
		if err := zipWriter.Close(); err != nil {
			t.Fatalf("close zip writer: %v", err)
		}
		return buffer.Bytes()
	default:
		return binaryContents
	}
}

func TestDuplicateRegistryIdentityIsResourceConflictWithoutBlockingOtherEnvironmentFamilies(t *testing.T) {
	root := t.TempDir()
	environments := filepath.Join(root, "environments")
	dependencies := filepath.Join(root, "dependencies")
	if err := os.MkdirAll(environments, 0o755); err != nil {
		t.Fatal(err)
	}
	entries := []*RegistryEntry{
		{Engine: EngineLlama, Version: "duplicate", BinaryPath: "llama/duplicate/llama-server.exe", Platform: PlatformString()},
		{Engine: EngineLlama, Version: "duplicate", BinaryPath: "llama/duplicate/other.exe", Platform: PlatformString()},
	}
	payload, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(environments, "registry.json"), payload, 0o600); err != nil {
		t.Fatal(err)
	}
	manager, err := NewManager(nil, ManagedRoots{Environments: environments, Dependencies: dependencies}, nil)
	if err != nil {
		t.Fatalf("duplicate registry identity blocked Manager composition: %v", err)
	}
	if manager.registry.Get(EngineLlama, "duplicate") != nil {
		t.Fatal("ambiguous registry identity became executable inventory")
	}
	results := manager.CheckSyncManagedEnvironment(context.Background(), root)
	foundConflict := false
	for _, result := range results {
		if result.Kind == "engine_registry" && result.Reference == "llama/duplicate" && result.Status == "conflict" && result.Reason == "ENGINE_REGISTRY_IDENTITY_CONFLICT" {
			foundConflict = true
		}
		if result.Kind == "environment_owner" && result.Status == "failed" {
			t.Fatalf("one registry conflict failed the complete environment owner: %+v", results)
		}
	}
	if !foundConflict {
		t.Fatalf("duplicate registry identity was not reported independently: %+v", results)
	}
	if _, err := manager.ensureLlama(context.Background(), EngineConfig{Kind: EngineLlama, Version: "duplicate"}); !errors.Is(err, ErrEngineRegistryReconciliationRequired) {
		t.Fatalf("ambiguous registry identity reached materialization: %v", err)
	}
	if _, err := os.Stat(filepath.Join(environments, string(EngineLlama), "duplicate")); !os.IsNotExist(err) {
		t.Fatalf("ambiguous registry identity modified owner material: %v", err)
	}
}

func makeFakeArchiveAssetWithRuntimeFiles(t *testing.T, assetName string, binaryName string, binaryContents []byte) []byte {
	t.Helper()

	const archiveRoot = "llama-b8575"
	const dylibName = "libmtmd.0.0.8575.dylib"
	const dylibLink = "libmtmd.0.dylib"
	dylibContents := []byte("fake-dylib")

	switch {
	case strings.HasSuffix(assetName, ".tar.gz"), strings.HasSuffix(assetName, ".tgz"):
		var buffer bytes.Buffer
		gzipWriter := gzip.NewWriter(&buffer)
		tarWriter := tar.NewWriter(gzipWriter)

		writeHeader := func(header *tar.Header, content []byte) {
			t.Helper()
			if err := tarWriter.WriteHeader(header); err != nil {
				t.Fatalf("write tar header %s: %v", header.Name, err)
			}
			if len(content) == 0 {
				return
			}
			if _, err := tarWriter.Write(content); err != nil {
				t.Fatalf("write tar contents %s: %v", header.Name, err)
			}
		}

		writeHeader(&tar.Header{
			Name: archiveRoot + "/" + binaryName,
			Mode: 0o755,
			Size: int64(len(binaryContents)),
		}, binaryContents)
		writeHeader(&tar.Header{
			Name: archiveRoot + "/" + dylibName,
			Mode: 0o755,
			Size: int64(len(dylibContents)),
		}, dylibContents)
		writeHeader(&tar.Header{
			Name:     archiveRoot + "/" + dylibLink,
			Mode:     0o777,
			Typeflag: tar.TypeSymlink,
			Linkname: dylibName,
		}, nil)

		if err := tarWriter.Close(); err != nil {
			t.Fatalf("close tar writer: %v", err)
		}
		if err := gzipWriter.Close(); err != nil {
			t.Fatalf("close gzip writer: %v", err)
		}
		return buffer.Bytes()
	default:
		t.Fatalf("runtime file archive helper only supports tar.gz assets, got %s", assetName)
		return nil
	}
}

func TestRegistryCRUD(t *testing.T) {
	dir := t.TempDir()

	reg, err := NewRegistry(dir)
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}

	if len(reg.List()) != 0 {
		t.Fatalf("expected empty registry, got %d entries", len(reg.List()))
	}
	if got := reg.Get(EngineLlama, "b8575"); got != nil {
		t.Fatalf("expected nil for missing entry, got %+v", got)
	}

	entry := &RegistryEntry{
		Engine:      EngineLlama,
		Version:     "b8575",
		BinaryPath:  filepath.Join(dir, "llama", "b8575", llamaBinaryName()),
		SHA256:      "abc123",
		Platform:    "darwin/arm64",
		InstalledAt: "2026-01-01T00:00:00Z",
	}
	if err := reg.Put(entry); err != nil {
		t.Fatalf("Put: %v", err)
	}

	got := reg.Get(EngineLlama, "b8575")
	if got == nil {
		t.Fatal("expected entry, got nil")
	}
	if got.BinaryPath != entry.BinaryPath {
		t.Errorf("expected binary path %s, got %s", entry.BinaryPath, got.BinaryPath)
	}
	if got.SHA256 != "abc123" {
		t.Errorf("expected sha256 abc123, got %s", got.SHA256)
	}
	if len(reg.List()) != 1 {
		t.Errorf("expected 1 entry, got %d", len(reg.List()))
	}

	if err := reg.Remove(EngineLlama, "b8575"); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if got := reg.Get(EngineLlama, "b8575"); got != nil {
		t.Errorf("expected nil after remove, got %+v", got)
	}
}

func TestRegistryPersistence(t *testing.T) {
	dir := t.TempDir()

	reg1, err := NewRegistry(dir)
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}

	wantBinary := filepath.Join(dir, "llama", "1.0.0", llamaBinaryName())
	if err := reg1.Put(&RegistryEntry{
		Engine:     EngineLlama,
		Version:    "1.0.0",
		BinaryPath: wantBinary,
		Platform:   "linux/amd64",
	}); err != nil {
		t.Fatalf("Put: %v", err)
	}

	reg2, err := NewRegistry(dir)
	if err != nil {
		t.Fatalf("NewRegistry reload: %v", err)
	}

	got := reg2.Get(EngineLlama, "1.0.0")
	if got == nil {
		t.Fatal("expected persisted entry, got nil")
	}
	if got.BinaryPath != wantBinary {
		t.Errorf("expected binary path %s, got %s", wantBinary, got.BinaryPath)
	}
}

func TestCopiedEnvironmentRegistryRebasesPrivateBinaryLocator(t *testing.T) {
	rootOne := filepath.Join(t.TempDir(), "root-one")
	environmentsOne := filepath.Join(rootOne, "environments")
	binaryOne := filepath.Join(environmentsOne, "llama", "1.0.0", llamaBinaryName())
	if err := os.MkdirAll(filepath.Dir(binaryOne), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binaryOne, []byte("engine"), 0o700); err != nil {
		t.Fatal(err)
	}
	registry, err := NewRegistry(environmentsOne)
	if err != nil {
		t.Fatal(err)
	}
	if err := registry.Put(&RegistryEntry{Engine: EngineLlama, Version: "1.0.0", BinaryPath: binaryOne, Platform: PlatformString()}); err != nil {
		t.Fatal(err)
	}

	rootTwo := filepath.Join(t.TempDir(), "root-two")
	if err := os.CopyFS(rootTwo, os.DirFS(rootOne)); err != nil {
		t.Fatal(err)
	}
	environmentsTwo := filepath.Join(rootTwo, "environments")
	reopened, err := NewRegistry(environmentsTwo)
	if err != nil {
		t.Fatal(err)
	}
	entry := reopened.Get(EngineLlama, "1.0.0")
	want := filepath.Join(environmentsTwo, "llama", "1.0.0", llamaBinaryName())
	if entry == nil || entry.BinaryPath != want {
		t.Fatalf("copied registry entry = %+v, want binary %q", entry, want)
	}
	payload, err := os.ReadFile(filepath.Join(environmentsTwo, "registry.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(payload), rootOne) || strings.Contains(string(payload), rootTwo) || !strings.Contains(string(payload), "llama/1.0.0") {
		t.Fatalf("registry did not persist a root-relative owner locator: %s", payload)
	}
}

func TestRegistryListReturnsCopies(t *testing.T) {
	dir := t.TempDir()
	reg, err := NewRegistry(dir)
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	wantBinary := filepath.Join(dir, "llama", "1.0.0", llamaBinaryName())
	if err := reg.Put(&RegistryEntry{
		Engine:     EngineLlama,
		Version:    "1.0.0",
		BinaryPath: wantBinary,
		Platform:   "linux/amd64",
	}); err != nil {
		t.Fatalf("Put: %v", err)
	}

	entries := reg.List()
	if len(entries) != 1 {
		t.Fatalf("expected one entry, got %d", len(entries))
	}
	entries[0].BinaryPath = filepath.Join(dir, "mutated")

	got := reg.Get(EngineLlama, "1.0.0")
	if got == nil {
		t.Fatal("expected stored entry")
	}
	if got.BinaryPath != wantBinary {
		t.Fatalf("registry entry was mutated through List(): %q", got.BinaryPath)
	}
}

func TestRegistryAtomicWrite(t *testing.T) {
	dir := t.TempDir()

	reg, err := NewRegistry(dir)
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}

	if err := reg.Put(&RegistryEntry{
		Engine:  EngineSpeech,
		Version: "sys",
	}); err != nil {
		t.Fatalf("Put: %v", err)
	}

	tmpPath := filepath.Join(dir, "registry.json.tmp")
	if _, err := os.Stat(tmpPath); !os.IsNotExist(err) {
		t.Errorf("expected no tmp file, but it exists")
	}

	jsonPath := filepath.Join(dir, "registry.json")
	if _, err := os.Stat(jsonPath); err != nil {
		t.Errorf("expected registry.json to exist: %v", err)
	}
}

func TestRegistryPutRollsBackInMemoryWhenPersistenceFails(t *testing.T) {
	dir := t.TempDir()
	registry, err := NewRegistry(dir)
	if err != nil {
		t.Fatal(err)
	}
	badTarget := filepath.Join(t.TempDir(), "registry-target-is-directory")
	if err := os.MkdirAll(badTarget, 0o755); err != nil {
		t.Fatal(err)
	}
	registry.path = badTarget
	entry := &RegistryEntry{
		Engine: EngineLlama, Version: "1.0.0",
		BinaryPath: filepath.Join(dir, string(EngineLlama), "1.0.0", llamaBinaryName()),
		Platform:   currentGOOS() + "/" + currentGOARCH(),
	}
	if err := registry.Put(entry); err == nil {
		t.Fatal("registry persistence failure unexpectedly succeeded")
	}
	if got := registry.Get(EngineLlama, "1.0.0"); got != nil {
		t.Fatalf("failed registry persistence left an in-memory entry: %+v", got)
	}
}

func TestRegistryConcurrentCrossSlotPutsPreserveAllEntries(t *testing.T) {
	dir := t.TempDir()
	regA, err := NewRegistry(dir)
	if err != nil {
		t.Fatal(err)
	}
	regB, err := NewRegistry(dir)
	if err != nil {
		t.Fatal(err)
	}

	const count = 8
	errCh := make(chan error, count*2)
	for i := range count {
		verA := "slot-a-" + string(rune('a'+i))
		verB := "slot-b-" + string(rune('a'+i))
		go func(v string) {
			errCh <- regA.Put(&RegistryEntry{
				Engine:     EngineLlama,
				Version:    v,
				BinaryPath: filepath.Join(dir, string(EngineLlama), v, llamaBinaryName()),
				Platform:   PlatformString(),
			})
		}(verA)
		go func(v string) {
			errCh <- regB.Put(&RegistryEntry{
				Engine:     EngineLlama,
				Version:    v,
				BinaryPath: filepath.Join(dir, string(EngineLlama), v, llamaBinaryName()),
				Platform:   PlatformString(),
			})
		}(verB)
	}
	for range count * 2 {
		if err := <-errCh; err != nil {
			t.Fatalf("concurrent cross-slot Put failed: %v", err)
		}
	}

	reloaded, err := NewRegistry(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := len(reloaded.List()); got != count*2 {
		t.Fatalf("reloaded registry has %d entries, want %d (concurrent slot overwrote entries)", got, count*2)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".tmp") {
			t.Fatalf("stale registry temp file left behind: %s", entry.Name())
		}
	}
}

func TestRegistryLongLivedReaderDetectsCrossSlotUpdatesAndConcurrentOpen(t *testing.T) {
	dir := t.TempDir()
	regA, err := NewRegistry(dir)
	if err != nil {
		t.Fatal(err)
	}
	regB, err := NewRegistry(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := regB.Get(EngineLlama, "cross-slot-v1"); got != nil {
		t.Fatalf("expected nil before slot A Put, got %+v", got)
	}

	binaryPath := filepath.Join(dir, string(EngineLlama), "cross-slot-v1", llamaBinaryName())
	if err := regA.Put(&RegistryEntry{
		Engine:      EngineLlama,
		Version:     "cross-slot-v1",
		BinaryPath:  binaryPath,
		SHA256:      "deadbeef",
		Platform:    PlatformString(),
		InstalledAt: "2026-01-01T00:00:00Z",
	}); err != nil {
		t.Fatalf("slot A Put: %v", err)
	}

	// Long-lived reader B must detect A's on-disk write via Get and List.
	if got := regB.Get(EngineLlama, "cross-slot-v1"); got == nil || got.SHA256 != "deadbeef" || got.BinaryPath != binaryPath {
		t.Fatalf("slot B Get did not reload slot A Put: %+v", got)
	}
	if list := regB.List(); len(list) != 1 || list[0].Version != "cross-slot-v1" {
		t.Fatalf("slot B List did not reload slot A Put: %+v", list)
	}

	// Removal by A must be observed by B.
	if err := regA.Remove(EngineLlama, "cross-slot-v1"); err != nil {
		t.Fatalf("slot A Remove: %v", err)
	}
	if got := regB.Get(EngineLlama, "cross-slot-v1"); got != nil {
		t.Fatalf("slot B Get did not observe slot A Remove: %+v", got)
	}

	// Corrupting registry.json on disk must be detected by B's Conflicts and ConflictReason.
	if err := os.WriteFile(filepath.Join(dir, "registry.json"), []byte("{not-json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if conflicts := regB.Conflicts(); len(conflicts) != 1 || conflicts[0].Reason != "ENGINE_REGISTRY_DOCUMENT_INVALID" {
		t.Fatalf("slot B Conflicts did not reload corrupt registry: %+v", conflicts)
	}
	if reason := regB.ConflictReason(EngineLlama, "cross-slot-v1"); reason != "ENGINE_REGISTRY_DOCUMENT_INVALID" {
		t.Fatalf("slot B ConflictReason = %q, want ENGINE_REGISTRY_DOCUMENT_INVALID", reason)
	}

	// Restore valid empty JSON and stress concurrent writes + openRegistry/Get on Windows.
	if err := os.WriteFile(filepath.Join(dir, "registry.json"), []byte("[]"), 0o644); err != nil {
		t.Fatal(err)
	}
	const iterations = 16
	errCh := make(chan error, iterations*3)
	for i := range iterations {
		ver := "stress-" + string(rune('a'+(i%26))) + string(rune('0'+(i/26)))
		go func(v string) {
			errCh <- regA.Put(&RegistryEntry{
				Engine:     EngineLlama,
				Version:    v,
				BinaryPath: filepath.Join(dir, string(EngineLlama), v, llamaBinaryName()),
				Platform:   PlatformString(),
			})
		}(ver)
		go func() {
			opened, openErr := NewRegistry(dir)
			if openErr == nil {
				_ = opened.List()
			}
			errCh <- openErr
		}()
		go func(v string) {
			_ = regB.Get(EngineLlama, v)
			errCh <- nil
		}(ver)
	}
	for range iterations * 3 {
		if err := <-errCh; err != nil {
			t.Fatalf("concurrent openRegistry/Put/Get failed: %v", err)
		}
	}
}

func TestPromoteManagedBinaryDirectoryDeletesReadOnlyBackupFiles(t *testing.T) {
	parent := t.TempDir()
	dest := filepath.Join(parent, "uv")
	candidate := filepath.Join(parent, ".uv-stage")
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(candidate, 0o755); err != nil {
		t.Fatal(err)
	}
	// Simulate an older install with a 0o444 read-only uv.manifest.json that
	// previously caused Windows os.RemoveAll(.uv.replaced-*) to fail.
	oldManifest := filepath.Join(dest, managedUVManifestFileName)
	if err := os.WriteFile(oldManifest, []byte(`{"schema_version":1}`), 0o444); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(oldManifest, 0o444); err != nil {
		t.Fatal(err)
	}
	newExe := filepath.Join(candidate, filepath.Base(managedUVPath(candidate)))
	if err := os.WriteFile(newExe, []byte("new-uv-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeManagedUVManifest(candidate, managedUVArchiveSpec{ArchiveName: "uv.zip", SHA256: "abc"}); err != nil {
		t.Fatalf("writeManagedUVManifest: %v", err)
	}
	if err := promoteManagedBinaryDirectory(dest, candidate); err != nil {
		t.Fatalf("promoteManagedBinaryDirectory: %v", err)
	}
	entries, err := os.ReadDir(parent)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.Contains(entry.Name(), ".replaced-") {
			t.Fatalf("read-only backup directory leaked after promotion: %s", entry.Name())
		}
	}
	info, err := os.Stat(filepath.Join(dest, managedUVManifestFileName))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0o200 == 0 {
		t.Fatalf("uv.manifest.json remained read-only: mode=%o", info.Mode().Perm())
	}
}
