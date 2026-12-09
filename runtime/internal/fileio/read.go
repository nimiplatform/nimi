package fileio

import "io"

// ReadFile reads one snapshot of a file whose owner can atomically replace it.
func ReadFile(path string) ([]byte, error) {
	f, err := OpenSharedRead(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(f)
}
