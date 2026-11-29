//go:build darwin && arm64 && cgo

// @nimi-authority: rule.nimi.runtime.local-compute.r067
// @nimi-authority: rule.nimi.runtime.local-compute.r085

package engine

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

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
		ExpectedRunnerSHA256:           macOSProductMLXRunnerSHA256,
		ExpectedMetallibSHA256:         macOSProductMLXMetallibSHA256,
		DevRunnerPath:                  devRunnerPath,
		DevMetallibPath:                devMetallibPath,
		CodeSignatureVerifier:          verifyMacOSMLXRunnerSignature,
	}, nil
}

// verifyMacOSMLXRunnerSignature enforces Hardened Runtime, Library Validation
// (no forbidden entitlements), exact signing identifier, Team ID, and single
// native arm64 Mach-O slice.
func verifyMacOSMLXRunnerSignature(executablePath, signingIdentifier, teamID string) error {
	if out, err := exec.Command("/usr/bin/codesign", "--verify", "--strict", "--verbose=4", executablePath).CombinedOutput(); err != nil {
		return fmt.Errorf("codesign verify failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	detailOut, err := exec.Command("/usr/bin/codesign", "--display", "--verbose=4", executablePath).CombinedOutput()
	if err != nil {
		return fmt.Errorf("codesign display failed: %w (%s)", err, strings.TrimSpace(string(detailOut)))
	}
	detail := string(detailOut)
	if !hasExactLine(detail, "Identifier="+signingIdentifier) {
		return fmt.Errorf("codesign identifier mismatch for %s", signingIdentifier)
	}
	if !hasExactLine(detail, "TeamIdentifier="+teamID) {
		return fmt.Errorf("codesign TeamIdentifier mismatch")
	}
	if !strings.Contains(detail, "Authority=Developer ID Application:") ||
		!strings.Contains(detail, "Timestamp=") ||
		!hasHardenedRuntimeFlag(detail) {
		return fmt.Errorf("codesign output does not satisfy hardened Developer ID policy")
	}

	entitlementsOut, err := exec.Command("/usr/bin/codesign", "--display", "--entitlements", ":-", executablePath).CombinedOutput()
	if err != nil {
		return fmt.Errorf("codesign entitlements inspection failed: %w", err)
	}
	entitlements := string(entitlementsOut)
	for _, forbidden := range []string{
		"com.apple.security.cs.disable-library-validation",
		"com.apple.security.cs.allow-unsigned-executable-memory",
		"com.apple.security.cs.debugger",
		"com.apple.security.get-task-allow",
	} {
		if strings.Contains(entitlements, forbidden) {
			return fmt.Errorf("forbidden macOS entitlement %s present on MLX runner", forbidden)
		}
	}

	archsOut, err := exec.Command("/usr/bin/lipo", "-archs", executablePath).CombinedOutput()
	if err != nil {
		return fmt.Errorf("lipo inspect MLX runner failed: %w", err)
	}
	if strings.TrimSpace(string(archsOut)) != "arm64" {
		return fmt.Errorf("MLX runner architecture must be exact arm64, got %q", strings.TrimSpace(string(archsOut)))
	}
	return nil
}

func hasExactLine(multiline, expected string) bool {
	for _, line := range strings.Split(multiline, "\n") {
		if strings.TrimSpace(line) == expected {
			return true
		}
	}
	return false
}

func hasHardenedRuntimeFlag(detail string) bool {
	for _, line := range strings.Split(detail, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.Contains(trimmed, "flags=0x") && strings.Contains(strings.ToLower(trimmed), "runtime") {
			return true
		}
	}
	return false
}
