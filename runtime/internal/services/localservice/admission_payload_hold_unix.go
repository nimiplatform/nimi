//go:build unix

package localservice

import "os"

func openVerificationFile(path string) (*os.File, error) {
	return os.Open(path)
}
