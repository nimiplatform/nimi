package engine

import (
	"archive/zip"
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestExtractAudioCppAdmittedPackageFilesSkipsNonProductEntries(t *testing.T) {
	archivePath := filepath.Join(t.TempDir(), "audio-cpp.zip")
	file, err := os.Create(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	writer := zip.NewWriter(file)
	entries := append(append([]string(nil), audioCppPackageAdmittedFiles...),
		"audiocpp_server.exe", "tools/model_manager_v2.py", "model_specs/minimax_music3.json", "assets/model_manager/vocab.json")
	for _, name := range entries {
		entry, createErr := writer.Create(name)
		if createErr != nil {
			t.Fatal(createErr)
		}
		if _, writeErr := entry.Write([]byte("fixture:" + name)); writeErr != nil {
			t.Fatal(writeErr)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	destination := t.TempDir()
	if err := extractAudioCppAdmittedPackageFiles(archivePath, destination); err != nil {
		t.Fatal(err)
	}
	for _, name := range audioCppPackageAdmittedFiles {
		if _, err := os.Stat(filepath.Join(destination, name)); err != nil {
			t.Fatalf("admitted artifact %s: %v", name, err)
		}
	}
	for _, name := range []string{"audiocpp_server.exe", "tools", "model_specs", "assets"} {
		if _, err := os.Stat(filepath.Join(destination, name)); !os.IsNotExist(err) {
			t.Fatalf("rejected package entry %s was materialized: %v", name, err)
		}
	}
}

func TestAudioCppRegistryEvidenceRejectsCorruptedRuntimeDLL(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("audio.cpp package is admitted only on windows/amd64")
	}
	root := t.TempDir()
	for _, name := range audioCppPackageAdmittedFiles {
		if err := os.WriteFile(filepath.Join(root, name), []byte("fixture:"+name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	fileDigests, err := audioCppPackageFileSHA256(root)
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine: EngineAudioCPP, Version: AudioCppPackageVersion,
		BinaryPath: filepath.Join(root, AudioCppCLIExecutableName),
		SHA256:     AudioCppPackageArchiveSHA256, BinarySHA256: fileDigests[AudioCppCLIExecutableName],
		AudioCppFileSHA256: fileDigests, Platform: "windows/amd64", AssetName: AudioCppPackageAssetName,
		AcceleratorPlane: "cuda13",
	}
	manager := &Manager{}
	if _, err := manager.audioCppStatusFromRegistryEntry(entry); err != nil {
		t.Fatalf("valid owner file evidence = %v", err)
	}
	manager.registry = &Registry{
		root: filepath.Dir(root), entries: map[string]*RegistryEntry{
			registryKey(EngineAudioCPP, AudioCppPackageVersion): cloneRegistryEntry(entry),
		},
		conflictEntries: make(map[string][]*RegistryEntry),
	}
	adapter := NewServiceAdapter(manager)
	if err := adapter.VerifyEngineBinaryDependency("audio-cpp", AudioCppPackageVersion, entry.BinaryPath); err != nil {
		t.Fatalf("exact selected-source path verification = %v", err)
	}
	if err := adapter.VerifyEngineBinaryDependency("audio-cpp", AudioCppPackageVersion, filepath.Join(t.TempDir(), AudioCppCLIExecutableName)); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("different selected-source path passed owner verification: %v", err)
	}
	corrupted := "msvcp140.dll"
	if err := os.WriteFile(filepath.Join(root, corrupted), []byte("corrupted runtime bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.audioCppStatusFromRegistryEntry(entry); err == nil || !strings.Contains(err.Error(), corrupted+" SHA-256 evidence mismatch") {
		t.Fatalf("corrupted runtime DLL evidence = %v", err)
	}
}

func TestAudioCppHotPathReusesVerifiedFileProofsAndFailsOnTamper(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := AudioCppPackageForPlatform(platform)
	if err != nil {
		t.Skipf("audio.cpp unsupported on %s", platform)
	}
	root := t.TempDir()
	for _, name := range identity.AdmittedFiles {
		mode := os.FileMode(0o644)
		if name == identity.ExecutableName {
			mode = 0o755
		}
		if err := os.WriteFile(filepath.Join(root, name), []byte("fixture:"+name), mode); err != nil {
			t.Fatal(err)
		}
	}
	fileDigests, fileIdentities, _, err := audioCppFilesSHA256AndIdentities(root, identity.AdmittedFiles)
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine:                 EngineAudioCPP,
		Version:                AudioCppPackageVersion,
		BinaryPath:             filepath.Join(root, identity.ExecutableName),
		SHA256:                 identity.ArchiveSHA256,
		BinarySHA256:           fileDigests[identity.ExecutableName],
		AudioCppFileSHA256:     fileDigests,
		AudioCppFileIdentities: fileIdentities,
		Platform:               identity.Platform,
		AssetName:              identity.AssetName,
		AcceleratorPlane:       identity.AcceleratorPlane,
	}

	var hashes int
	manager := &Manager{}
	manager.verifiedFileProofs.hashFile = func(_ context.Context, path string) (string, error) {
		hashes++
		return sha256File(path)
	}

	// Cold call with persisted AudioCppFileIdentities must skip all 22 file SHA-256 hashes.
	if _, err := manager.audioCppStatusFromRegistryEntry(entry); err != nil {
		t.Fatalf("first hot verification: %v", err)
	}
	if hashes != 0 {
		t.Fatalf("persisted identity hot call hashed %d files, want 0", hashes)
	}
	// Second warm call hits verifiedFileProofs cache (0 hashes).
	if _, err := manager.audioCppStatusFromRegistryEntry(entry); err != nil {
		t.Fatalf("second hot verification: %v", err)
	}
	if hashes != 0 {
		t.Fatalf("warm cache hot call hashed %d files, want 0", hashes)
	}
	// Strict install/repair verification always hashes every file once (no duplicate binary hash).
	if _, err := manager.audioCppStatusFromRegistryEntryStrict(entry); err != nil {
		t.Fatalf("strict verification: %v", err)
	}
	if hashes != len(identity.AdmittedFiles) {
		t.Fatalf("strict verification hashed %d files, want %d (no duplicate binary SHA)", hashes, len(identity.AdmittedFiles))
	}

	// Tampering an admitted file must bypass proof cache, re-hash, and fail closed.
	hashes = 0
	tampered := identity.AdmittedFiles[0]
	if err := os.WriteFile(filepath.Join(root, tampered), []byte("tampered-audio-cpp-payload"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.audioCppStatusFromRegistryEntry(entry); err == nil || !strings.Contains(err.Error(), "SHA-256 evidence mismatch") {
		t.Fatalf("tampered file verification = %v, want SHA-256 evidence mismatch", err)
	}
	if hashes == 0 {
		t.Fatal("tampered file did not trigger full SHA-256 re-verification")
	}
}
