// @nimi-authority: rule.nimi.runtime.local-compute.r067
// @nimi-authority: rule.nimi.runtime.local-compute.r085
// @nimi-authority: rule.nimi.runtime.local-compute.r110

package engine

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// EngineMLX identifies the Runtime-private supervised Apple Silicon MLX runner.
const EngineMLX EngineKind = "mlx"

const (
	MLXPackageVersion           = "0.2.1"
	MLXAudioSwiftTag            = "v0.2.1"
	MLXAudioSwiftCommit         = "ff174ab2e961aa7516dedecf273be54c24b6426d" // pragma: allowlist secret -- public upstream git commit
	MLXSwiftVersion             = "0.33.0"
	MLXSwiftCommit              = "7ede4fd6d05f63305c1c0ebf4f8c1909a637c574" // pragma: allowlist secret -- public upstream git commit
	MLXRunnerExecutableName     = "nimi-mlx-runner"
	MLXMetallibFilename         = "mlx.metallib"
	MLXRunnerProtocolVersion    = "nimi-mlx-runner/1"
	MLXSigningIdentifier        = "ai.nimi.runtime.mlx-runner"
	MLXBundledExecutableRelPath = "Contents/Helpers/nimi-mlx-runner"
	MLXBundledMetallibRelPath   = "Contents/Resources/mlx/mlx.metallib"
	MLXModelModuleVoxCPM2       = "voxcpm2"
)

// Signed macOS release builds inject exact post-sign runner and Metal shader
// library SHA-256 digests before sealing nimi-runtime. Both remain empty in
// source-development builds.
var (
	macOSProductMLXRunnerSHA256   string
	macOSProductMLXMetallibSHA256 string
)

// MLXPackageIdentity defines the pinned Runtime-private supervised MLX package
// identity for an admitted host tuple.
type MLXPackageIdentity struct {
	Platform         string
	Version          string
	ExecutableName   string
	MetallibName     string
	AcceleratorPlane string
	ProtocolVersion  string
	SigningID        string
	MLXAudioSwiftTag string
	MLXAudioSwiftSHA string
	MLXSwiftVersion  string
	MLXSwiftSHA      string
	SupportedModules []string
}

// MLXPackageForPlatform returns the canonical MLX package identity for the
// exact host tuple. Only darwin/arm64 Metal is admitted.
func MLXPackageForPlatform(platform string) (MLXPackageIdentity, error) {
	normalized := strings.ToLower(strings.TrimSpace(platform))
	switch normalized {
	case "darwin/arm64":
		return MLXPackageIdentity{
			Platform:         "darwin/arm64",
			Version:          MLXPackageVersion,
			ExecutableName:   MLXRunnerExecutableName,
			MetallibName:     MLXMetallibFilename,
			AcceleratorPlane: "metal",
			ProtocolVersion:  MLXRunnerProtocolVersion,
			SigningID:        MLXSigningIdentifier,
			MLXAudioSwiftTag: MLXAudioSwiftTag,
			MLXAudioSwiftSHA: MLXAudioSwiftCommit,
			MLXSwiftVersion:  MLXSwiftVersion,
			MLXSwiftSHA:      MLXSwiftCommit,
			SupportedModules: []string{MLXModelModuleVoxCPM2},
		}, nil
	default:
		return MLXPackageIdentity{}, fmt.Errorf("mlx native engine package is unsupported on %s", platform)
	}
}

// MLXBundleMode distinguishes sealed production macOS bundles from explicit
// source-development artifacts.
type MLXBundleMode string

const (
	MLXBundleModeSignedProduct MLXBundleMode = "signed_product"
	MLXBundleModeDevelopment   MLXBundleMode = "source_development"
)

// MLXCodeSignatureVerifier verifies the macOS Developer ID signature, matching
// Team ID, Hardened Runtime, Library Validation compliance, and arm64 slice.
type MLXCodeSignatureVerifier func(executablePath, signingIdentifier, teamID string) error

// MLXBundleTrustConfig supplies explicit trust inputs for resolving and
// verifying the MLX runner binary and compiled mlx.metallib bundle.
type MLXBundleTrustConfig struct {
	TeamID                         string
	InstalledRuntimeExecutablePath string
	CurrentExecutablePath          string
	ExpectedRunnerSHA256           string
	ExpectedMetallibSHA256         string
	DevRunnerPath                  string
	DevMetallibPath                string
	CodeSignatureVerifier          MLXCodeSignatureVerifier
}

// MLXResolvedBundle holds verified, canonical, regular non-symlink paths and
// measured SHA-256 digests for the MLX runner binary and compiled metallib.
type MLXResolvedBundle struct {
	Mode           MLXBundleMode
	RunnerPath     string
	RunnerSHA256   string
	MetallibPath   string
	MetallibSHA256 string
	TeamID         string
}

// ResolveMLXRunnerBundle resolves and verifies the MLX runner executable and
// mlx.metallib resource according to the macOS signing, Library Validation, and
// fail-closed digest verification contract (r067/r085).
func ResolveMLXRunnerBundle(cfg MLXBundleTrustConfig) (MLXResolvedBundle, error) {
	teamID := strings.TrimSpace(cfg.TeamID)
	expectedRunner := strings.ToLower(strings.TrimSpace(cfg.ExpectedRunnerSHA256))
	expectedMetallib := strings.ToLower(strings.TrimSpace(cfg.ExpectedMetallibSHA256))

	if teamID == "" && expectedRunner == "" && expectedMetallib == "" {
		return resolveDevelopmentMLXBundle(cfg)
	}
	return resolveSignedProductMLXBundle(cfg, teamID, expectedRunner, expectedMetallib)
}

func resolveSignedProductMLXBundle(
	cfg MLXBundleTrustConfig,
	teamID string,
	expectedRunnerSHA256 string,
	expectedMetallibSHA256 string,
) (MLXResolvedBundle, error) {
	if !isValidMacOSTeamID(teamID) {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: macOS Team ID is missing or invalid")
	}
	if !isExactSHA256Hex(expectedRunnerSHA256) {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: bundled MLX runner SHA-256 identity is missing or invalid")
	}
	if !isExactSHA256Hex(expectedMetallibSHA256) {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: bundled mlx.metallib SHA-256 identity is missing or invalid")
	}
	if cfg.CodeSignatureVerifier == nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: macOS code signature verifier is unavailable")
	}
	installedRuntime := filepath.Clean(strings.TrimSpace(cfg.InstalledRuntimeExecutablePath))
	currentExecutable := filepath.Clean(strings.TrimSpace(cfg.CurrentExecutablePath))
	if installedRuntime == "" || !filepath.IsAbs(installedRuntime) || currentExecutable != installedRuntime {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: bundled MLX runner requires the installed macOS Runtime")
	}
	appBundleRoot, err := macOSAppBundleRootFromRuntimeExecutable(installedRuntime)
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: %w", err)
	}

	runnerPath := filepath.Join(appBundleRoot, filepath.FromSlash(MLXBundledExecutableRelPath))
	metallibPath := filepath.Join(appBundleRoot, filepath.FromSlash(MLXBundledMetallibRelPath))

	runnerSHA256, err := verifyRegularFileSHA256(runnerPath, expectedRunnerSHA256, "bundled macOS MLX runner")
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: %w", err)
	}
	metallibSHA256, err := verifyRegularFileSHA256(metallibPath, expectedMetallibSHA256, "bundled macOS mlx.metallib")
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: %w", err)
	}
	if err := cfg.CodeSignatureVerifier(runnerPath, MLXSigningIdentifier, teamID); err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve signed MLX bundle: verify runner signature: %w", err)
	}

	return MLXResolvedBundle{
		Mode:           MLXBundleModeSignedProduct,
		RunnerPath:     runnerPath,
		RunnerSHA256:   runnerSHA256,
		MetallibPath:   metallibPath,
		MetallibSHA256: metallibSHA256,
		TeamID:         teamID,
	}, nil
}

func resolveDevelopmentMLXBundle(cfg MLXBundleTrustConfig) (MLXResolvedBundle, error) {
	runnerPath := strings.TrimSpace(cfg.DevRunnerPath)
	metallibPath := strings.TrimSpace(cfg.DevMetallibPath)
	if runnerPath == "" || !filepath.IsAbs(runnerPath) || filepath.Clean(runnerPath) != runnerPath {
		return MLXResolvedBundle{}, fmt.Errorf("resolve development MLX bundle: canonical absolute runner path is required")
	}
	if metallibPath == "" || !filepath.IsAbs(metallibPath) || filepath.Clean(metallibPath) != metallibPath {
		return MLXResolvedBundle{}, fmt.Errorf("resolve development MLX bundle: canonical absolute mlx.metallib path is required")
	}

	runnerSHA256, err := verifyRegularFileSHA256(runnerPath, "", "development MLX runner")
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve development MLX bundle: %w", err)
	}
	metallibSHA256, err := verifyRegularFileSHA256(metallibPath, "", "development mlx.metallib")
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve development MLX bundle: %w", err)
	}
	canonicalRunner, err := filepath.EvalSymlinks(runnerPath)
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve development MLX bundle runner realpath: %w", err)
	}
	canonicalMetallib, err := filepath.EvalSymlinks(metallibPath)
	if err != nil {
		return MLXResolvedBundle{}, fmt.Errorf("resolve development MLX bundle metallib realpath: %w", err)
	}

	return MLXResolvedBundle{
		Mode:           MLXBundleModeDevelopment,
		RunnerPath:     filepath.Clean(canonicalRunner),
		RunnerSHA256:   runnerSHA256,
		MetallibPath:   filepath.Clean(canonicalMetallib),
		MetallibSHA256: metallibSHA256,
	}, nil
}

func macOSAppBundleRootFromRuntimeExecutable(runtimeExecutablePath string) (string, error) {
	launchServicesDir := filepath.Dir(runtimeExecutablePath)
	libraryDir := filepath.Dir(launchServicesDir)
	contentsDir := filepath.Dir(libraryDir)
	appRoot := filepath.Dir(contentsDir)
	if filepath.Base(launchServicesDir) != "LaunchServices" ||
		filepath.Base(libraryDir) != "Library" ||
		filepath.Base(contentsDir) != "Contents" ||
		!strings.HasSuffix(filepath.Base(appRoot), ".app") {
		return "", fmt.Errorf("runtime executable path %q is not inside a macOS LaunchServices bundle", runtimeExecutablePath)
	}
	return appRoot, nil
}

func verifyRegularFileSHA256(path, expectedHex, label string) (string, error) {
	if strings.ContainsRune(path, 0) {
		return "", fmt.Errorf("%s path contains NUL byte", label)
	}
	info, err := os.Lstat(path)
	if err != nil {
		return "", fmt.Errorf("inspect %s: %w", label, err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%s must be a regular non-symlink file", label)
	}
	actual, err := sha256File(path)
	if err != nil {
		return "", fmt.Errorf("hash %s: %w", label, err)
	}
	actual = strings.ToLower(strings.TrimSpace(actual))
	if expectedHex != "" && actual != expectedHex {
		return "", fmt.Errorf("%s SHA-256 mismatch: expected=%s actual=%s", label, expectedHex, actual)
	}
	return actual, nil
}

func isValidMacOSTeamID(value string) bool {
	if len(value) != 10 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) {
			return false
		}
	}
	return true
}

func isExactSHA256Hex(value string) bool {
	if len(value) != sha256.Size*2 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil && value == strings.ToLower(value)
}
