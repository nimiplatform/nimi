//go:build darwin && arm64 && !cgo

package sherpaworker

func verifyDarwinSherpaPackageTrust(string) error {
	return nil
}
