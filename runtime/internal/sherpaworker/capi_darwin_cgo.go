//go:build darwin && arm64 && cgo

package sherpaworker

import (
	"fmt"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	// DarwinBundledSherpaSigningIdentifier is the Developer ID signing identifier for bundled libsherpa-onnx-c-api.dylib.
	DarwinBundledSherpaSigningIdentifier = "ai.nimi.runtime.sherpa-onnx"
	// DarwinBundledSherpaORTSigningIdentifier is the Developer ID signing identifier for Sherpa's bundled paired libonnxruntime.dylib.
	DarwinBundledSherpaORTSigningIdentifier = "ai.nimi.runtime.sherpa-onnx.onnxruntime"
)

// BundledSherpaPackageDir returns the fixed signed macOS Desktop bundle directory
// for Sherpa-ONNX when running a production signed macOS build with an embedded Team ID.
func BundledSherpaPackageDir() string {
	if protectedlocal.MacOSTeamID == "" {
		return ""
	}
	return filepath.Join(protectedlocal.MacOSDesktopApplicationPath, "Contents", "Frameworks", "sherpa-onnx")
}

// VerifyBundledSherpaLibraries verifies Developer ID code signatures for both bundled
// Sherpa-ONNX native libraries inside the installed macOS App bundle.
func VerifyBundledSherpaLibraries() error {
	dir := BundledSherpaPackageDir()
	if dir == "" {
		return fmt.Errorf("bundled sherpa-onnx is unavailable on this host")
	}
	if err := protectedlocal.VerifyMacOSEmbeddedCode(filepath.Join(dir, DarwinPairedORTLibraryName), DarwinBundledSherpaORTSigningIdentifier); err != nil {
		return fmt.Errorf("verify bundled sherpa %s: %w", DarwinPairedORTLibraryName, err)
	}
	if err := protectedlocal.VerifyMacOSEmbeddedCode(filepath.Join(dir, DarwinPrimaryLibraryName), DarwinBundledSherpaSigningIdentifier); err != nil {
		return fmt.Errorf("verify bundled %s: %w", DarwinPrimaryLibraryName, err)
	}
	return nil
}

func verifyDarwinSherpaPackageTrust(packageDir string) error {
	return verifyDarwinSherpaPackageTrustWith(packageDir, BundledSherpaPackageDir(), VerifyBundledSherpaLibraries)
}

func verifyDarwinSherpaPackageTrustWith(packageDir, bundled string, verifyBundled func() error) error {
	if bundled == "" {
		return nil
	}
	if filepath.Clean(packageDir) != filepath.Clean(bundled) {
		return fmt.Errorf("sherpa-onnx package directory differs from the installed signed product bundle")
	}
	return verifyBundled()
}
