package engine

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMLXPackageForPlatformAdmitsOnlyAppleSiliconMetal(t *testing.T) {
	identity, err := MLXPackageForPlatform("darwin/arm64")
	if err != nil {
		t.Fatalf("MLXPackageForPlatform(darwin/arm64) failed: %v", err)
	}
	if identity.Platform != "darwin/arm64" ||
		identity.AcceleratorPlane != "metal" ||
		identity.ExecutableName != MLXRunnerExecutableName ||
		identity.MetallibName != MLXMetallibFilename ||
		identity.ProtocolVersion != MLXRunnerProtocolVersion ||
		identity.SigningID != MLXSigningIdentifier ||
		identity.MLXAudioSwiftTag != "v0.2.1" ||
		identity.MLXSwiftVersion != "0.33.0" ||
		len(identity.SupportedModules) != 1 ||
		identity.SupportedModules[0] != MLXModelModuleVoxCPM2 {
		t.Fatalf("unexpected MLX package identity: %+v", identity)
	}

	for _, platform := range []string{"windows/amd64", "darwin/amd64", "linux/amd64", "linux/arm64", ""} {
		if _, err := MLXPackageForPlatform(platform); err == nil {
			t.Fatalf("MLXPackageForPlatform(%q) unexpectedly succeeded", platform)
		}
	}
}

func TestResolveMLXRunnerBundleSignedProductContract(t *testing.T) {
	root := t.TempDir()
	appRoot := filepath.Join(root, "Nimi.app")
	runtimeExe := filepath.Join(appRoot, "Contents", "Library", "LaunchServices", "nimi-runtime")
	runnerPath := filepath.Join(appRoot, "Contents", "Helpers", MLXRunnerExecutableName)
	metallibPath := filepath.Join(appRoot, "Contents", "Resources", "mlx", MLXMetallibFilename)
	devRunnerPath := filepath.Join(root, "dev-runner")
	devMetallibPath := filepath.Join(root, "dev.metallib")

	for _, p := range []string{runtimeExe, runnerPath, metallibPath, devRunnerPath, devMetallibPath} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", p, err)
		}
	}
	if err := os.WriteFile(runtimeExe, []byte("runtime-macho"), 0o755); err != nil {
		t.Fatalf("write runtime: %v", err)
	}
	if err := os.WriteFile(runnerPath, []byte("signed-mlx-runner-arm64"), 0o755); err != nil {
		t.Fatalf("write runner: %v", err)
	}
	if err := os.WriteFile(metallibPath, []byte("MTLB-compiled-shaders"), 0o644); err != nil {
		t.Fatalf("write metallib: %v", err)
	}
	if err := os.WriteFile(devRunnerPath, []byte("dev-runner"), 0o755); err != nil {
		t.Fatalf("write dev runner: %v", err)
	}
	if err := os.WriteFile(devMetallibPath, []byte("dev-metallib"), 0o644); err != nil {
		t.Fatalf("write dev metallib: %v", err)
	}

	runnerSHA, err := sha256File(runnerPath)
	if err != nil {
		t.Fatalf("hash runner: %v", err)
	}
	metallibSHA, err := sha256File(metallibPath)
	if err != nil {
		t.Fatalf("hash metallib: %v", err)
	}

	verifiedCalls := 0
	baseCfg := MLXBundleTrustConfig{
		TeamID:                         "ABCDE12345",
		InstalledRuntimeExecutablePath: runtimeExe,
		CurrentExecutablePath:          runtimeExe,
		ExpectedRunnerSHA256:           runnerSHA,
		ExpectedMetallibSHA256:         metallibSHA,
		DevRunnerPath:                  devRunnerPath,
		DevMetallibPath:                devMetallibPath,
		CodeSignatureVerifier: func(execPath, signingID, teamID string) error {
			verifiedCalls++
			if execPath != runnerPath || signingID != MLXSigningIdentifier || teamID != "ABCDE12345" {
				return errors.New("unexpected signature verifier arguments")
			}
			return nil
		},
	}

	resolved, err := ResolveMLXRunnerBundle(baseCfg)
	if err != nil {
		t.Fatalf("ResolveMLXRunnerBundle(valid signed) failed: %v", err)
	}
	if resolved.Mode != MLXBundleModeSignedProduct ||
		resolved.RunnerPath != runnerPath ||
		resolved.RunnerSHA256 != runnerSHA ||
		resolved.MetallibPath != metallibPath ||
		resolved.MetallibSHA256 != metallibSHA ||
		resolved.TeamID != "ABCDE12345" ||
		verifiedCalls != 1 {
		t.Fatalf("unexpected resolved signed bundle: %+v calls=%d", resolved, verifiedCalls)
	}

	// Tampered metallib must fail closed and never fall back to dev paths.
	tamperedMetallib := baseCfg
	tamperedMetallib.ExpectedMetallibSHA256 = strings.Repeat("0", 64)
	if _, err := ResolveMLXRunnerBundle(tamperedMetallib); err == nil {
		t.Fatal("expected metallib SHA-256 mismatch to fail closed")
	}

	// Tampered runner digest must fail closed.
	tamperedRunner := baseCfg
	tamperedRunner.ExpectedRunnerSHA256 = strings.Repeat("f", 64)
	if _, err := ResolveMLXRunnerBundle(tamperedRunner); err == nil {
		t.Fatal("expected runner SHA-256 mismatch to fail closed")
	}

	// Non-installed runtime path must fail closed in signed mode.
	wrongRuntime := baseCfg
	wrongRuntime.CurrentExecutablePath = filepath.Join(root, "other-runtime")
	if _, err := ResolveMLXRunnerBundle(wrongRuntime); err == nil {
		t.Fatal("expected non-installed runtime executable to fail closed")
	}

	// Partial production seal config must fail closed rather than entering dev mode.
	partial := baseCfg
	partial.ExpectedMetallibSHA256 = ""
	if _, err := ResolveMLXRunnerBundle(partial); err == nil {
		t.Fatal("expected partial production seal config to fail closed")
	}

	// Code signature / Library Validation failure must fail closed.
	badSig := baseCfg
	badSig.CodeSignatureVerifier = func(string, string, string) error {
		return errors.New("forbidden disable-library-validation entitlement")
	}
	if _, err := ResolveMLXRunnerBundle(badSig); err == nil {
		t.Fatal("expected signature verification failure to fail closed")
	}
}

func TestResolveMLXRunnerBundleDevelopmentContract(t *testing.T) {
	root := t.TempDir()
	runner := filepath.Join(root, MLXRunnerExecutableName)
	metallib := filepath.Join(root, MLXMetallibFilename)
	if err := os.WriteFile(runner, []byte("dev-runner-bytes"), 0o755); err != nil {
		t.Fatalf("write runner: %v", err)
	}
	if err := os.WriteFile(metallib, []byte("dev-metallib-bytes"), 0o644); err != nil {
		t.Fatalf("write metallib: %v", err)
	}

	resolved, err := ResolveMLXRunnerBundle(MLXBundleTrustConfig{
		DevRunnerPath:   runner,
		DevMetallibPath: metallib,
	})
	if err != nil {
		t.Fatalf("ResolveMLXRunnerBundle(dev) failed: %v", err)
	}
	if resolved.Mode != MLXBundleModeDevelopment || resolved.RunnerPath != runner || resolved.MetallibPath != metallib || len(resolved.RunnerSHA256) != 64 || len(resolved.MetallibSHA256) != 64 {
		t.Fatalf("unexpected dev resolved bundle: %+v", resolved)
	}

	// Relative path (or ambient binary name) must be rejected.
	if _, err := ResolveMLXRunnerBundle(MLXBundleTrustConfig{
		DevRunnerPath:   MLXRunnerExecutableName,
		DevMetallibPath: metallib,
	}); err == nil {
		t.Fatal("expected relative runner path to be rejected")
	}

	// Missing metallib must fail closed.
	if _, err := ResolveMLXRunnerBundle(MLXBundleTrustConfig{
		DevRunnerPath:   runner,
		DevMetallibPath: filepath.Join(root, "missing.metallib"),
	}); err == nil {
		t.Fatal("expected missing metallib to fail closed")
	}
}
