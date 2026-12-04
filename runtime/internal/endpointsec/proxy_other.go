//go:build !darwin && !windows

package endpointsec

import "context"

func readOSProxy(_ context.Context) (SystemProxySnapshot, error) {
	return SystemProxySnapshot{}, nil
}
