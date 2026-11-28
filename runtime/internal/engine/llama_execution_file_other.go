//go:build !darwin && !windows

package engine

import (
	"errors"
	"os"
)

func pinLlamaExecutionFile(_, _ string) (*os.File, error) {
	return nil, errors.New("fixed-service llama execution unsupported on this platform")
}
