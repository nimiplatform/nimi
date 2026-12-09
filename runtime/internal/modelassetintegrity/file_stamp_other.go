//go:build !linux && !darwin && !windows

package modelassetintegrity

import "os"

func FileStamp(string, os.FileInfo) string { return "" }
