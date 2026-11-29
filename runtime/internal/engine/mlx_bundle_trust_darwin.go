//go:build darwin && arm64 && cgo

// @nimi-authority: rule.nimi.runtime.local-compute.r067
// @nimi-authority: rule.nimi.runtime.local-compute.r085

package engine

import (
	"fmt"
	"os"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

// DefaultMLXBundleTrustConfig constructs the darwin/arm64 bundle trust config
// from build-sealed product identities and native codesign verification.
func DefaultMLXBundleTrustConfig(devRunnerPath, devMetallibPath string) (MLXBundleTrustConfig, error) {
	executable, err := os.Executable()
	if err != nil {
		return MLXBundleTrustConfig{}, fmt.Errorf("resolve current runtime executable: %w", err)
	}
	return MLXBundleTrustConfig{
		TeamID:                         protectedlocal.MacOSTeamID,
		InstalledRuntimeExecutablePath: protectedlocal.MacOSRuntimeExecutablePath,
		CurrentExecutablePath:          executable,
		ExpectedMetallibSHA256:         macOSProductMLXMetallibSHA256,
		DevRunnerPath:                  devRunnerPath,
		DevMetallibPath:                devMetallibPath,
		CodeSignatureVerifier:          func(path, id, _ string) error { return protectedlocal.VerifyMacOSEmbeddedCode(path, id) },
	}, nil
}
