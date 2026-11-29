//go:build !(windows && amd64) && !(darwin && arm64)

package ortworker

import (
	"fmt"
	"runtime"
)

type Engine struct{}

func NewEngine(_ ServerConfig) (*Engine, error) {
	return nil, workerError(ErrCodeUnsupported, fmt.Errorf("native ONNX Runtime worker is unsupported on %s/%s", runtime.GOOS, runtime.GOARCH))
}

func (*Engine) Probe() (ProbeResult, error) {
	return ProbeResult{}, workerError(ErrCodeUnsupported, fmt.Errorf("native ONNX Runtime worker is unsupported on %s/%s", runtime.GOOS, runtime.GOARCH))
}

func (*Engine) Load(_ LoadRequest) (LoadResult, error) {
	return LoadResult{}, workerError(ErrCodeUnsupported, fmt.Errorf("native ONNX Runtime worker is unsupported on %s/%s", runtime.GOOS, runtime.GOARCH))
}

func (*Engine) Run(_ RunRequest) (RunResult, error) {
	return RunResult{}, workerError(ErrCodeUnsupported, fmt.Errorf("native ONNX Runtime worker is unsupported on %s/%s", runtime.GOOS, runtime.GOARCH))
}

func (*Engine) Unload() error { return nil }
func (*Engine) Close() error  { return nil }
