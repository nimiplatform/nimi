//go:build !darwin && !windows

package engine

import (
	"errors"
	"os"
)

func openPrivateEngineState(string) (*os.File, error) {
	return nil, errors.New("unsupported fixed-service engine platform")
}
