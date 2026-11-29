//go:build !darwin || !arm64 || !cgo

package ortworker

import "errors"

func BundledORTLibraryPath() string { return "" }

func VerifyBundledORTLibrary() error { return errors.New("bundled ORT is unavailable on this host") }
