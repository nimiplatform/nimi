//go:build unix

package fileio

import "os"

func OpenSharedRead(path string) (*os.File, error) {
	return os.Open(path)
}
