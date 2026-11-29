//go:build !(darwin && arm64 && cgo)

package engine

import "fmt"

// DefaultMLXBundleTrustConfig fails closed when not built for darwin/arm64 with cgo.
func DefaultMLXBundleTrustConfig(_, _ string) (MLXBundleTrustConfig, error) {
	return MLXBundleTrustConfig{}, fmt.Errorf("mlx native runner requires darwin/arm64 with cgo")
}
