//go:build darwin && arm64 && cgo

// @nimi-authority: rule.nimi.runtime.local-compute.r067
// @nimi-authority: rule.nimi.runtime.local-compute.r085

package engine

import (
	"context"
	"debug/macho"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

const macOSMLXCodesignTimeout = 15 * time.Second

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

// verifyMacOSMLXRunnerSignature enforces single-arch arm64 Mach-O executable
// layout via Go's stdlib debug/macho (without Xcode CLT shims), cryptographic
// Apple Developer ID trust anchor + Team ID + signing identifier via codesign
// requirement evaluation, Hardened Runtime, and Library Validation compliance.
func verifyMacOSMLXRunnerSignature(executablePath, signingIdentifier, teamID string) error {
	if !isSafeMacOSSigningIdentifier(signingIdentifier) {
		return fmt.Errorf("signing identifier %q is invalid", signingIdentifier)
	}
	if !isValidMacOSTeamID(teamID) {
		return fmt.Errorf("macOS Team ID is invalid")
	}
	if err := verifyMacOSArm64MachOExecutable(executablePath); err != nil {
		return err
	}

	// Cryptographically enforce exact signing identifier, Apple Developer ID
	// trust anchor, Developer ID leaf extension OID, and exact Team ID.
	requirement := fmt.Sprintf(
		`=identifier "%s" and anchor apple generic and certificate leaf[subject.OU] = "%s" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`,
		signingIdentifier,
		teamID,
	)
	if out, err := runBoundedCodesign("--verify", "--strict", "--verbose=4", "-R", requirement, executablePath); err != nil {
		return fmt.Errorf("codesign verify failed: %w (%s)", err, strings.TrimSpace(out))
	}

	detail, err := runBoundedCodesign("--display", "--verbose=4", executablePath)
	if err != nil {
		return fmt.Errorf("codesign display failed: %w (%s)", err, strings.TrimSpace(detail))
	}
	if !hasExactLine(detail, "Identifier="+signingIdentifier) {
		return fmt.Errorf("codesign identifier mismatch for %s", signingIdentifier)
	}
	if !hasExactLine(detail, "TeamIdentifier="+teamID) {
		return fmt.Errorf("codesign TeamIdentifier mismatch")
	}
	if !strings.Contains(detail, "Timestamp=") || !hasHardenedRuntimeFlag(detail) {
		return fmt.Errorf("codesign output does not satisfy hardened Developer ID policy")
	}

	entitlements, err := runBoundedCodesign("--display", "--entitlements", ":-", executablePath)
	if err != nil {
		return fmt.Errorf("codesign entitlements inspection failed: %w", err)
	}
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
	return nil
}

func verifyMacOSArm64MachOExecutable(executablePath string) error {
	native, err := macho.Open(executablePath)
	if err != nil {
		return fmt.Errorf("inspect MLX runner Mach-O header: %w", err)
	}
	defer func() { _ = native.Close() }()
	if native.Cpu != macho.CpuArm64 || native.Type != macho.TypeExec {
		return fmt.Errorf("MLX runner must be a single-arch arm64 Mach-O executable")
	}
	return nil
}

func runBoundedCodesign(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), macOSMLXCodesignTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/bin/codesign", args...).CombinedOutput()
	return string(out), err
}

func isSafeMacOSSigningIdentifier(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_') {
			return false
		}
	}
	return true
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
