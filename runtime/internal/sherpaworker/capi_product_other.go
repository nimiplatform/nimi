//go:build !darwin || !arm64 || !cgo

package sherpaworker

import "errors"

// BundledSherpaPackageDir returns empty outside signed darwin/arm64 cgo builds.
func BundledSherpaPackageDir() string { return "" }

// VerifyBundledSherpaLibraries reports unavailable outside signed darwin/arm64 cgo builds.
func VerifyBundledSherpaLibraries() error {
	return errors.New("bundled sherpa-onnx is unavailable on this host")
}
