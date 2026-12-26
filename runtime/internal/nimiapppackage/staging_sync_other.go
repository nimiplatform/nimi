//go:build !darwin

package nimiapppackage

import "os"

func syncStagedFile(file *os.File, _ bool) error {
	return file.Sync()
}
