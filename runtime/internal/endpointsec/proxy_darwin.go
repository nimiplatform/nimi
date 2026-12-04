//go:build darwin

package endpointsec

import (
	"context"
	"fmt"
	"os/exec"
)

const scutilPath = "/usr/sbin/scutil"

func readOSProxy(ctx context.Context) (SystemProxySnapshot, error) {
	path := scutilPath
	if _, err := exec.LookPath(path); err != nil {
		resolved, lookErr := exec.LookPath("scutil")
		if lookErr != nil {
			return SystemProxySnapshot{}, fmt.Errorf("endpointsec: locate scutil: %w", lookErr)
		}
		path = resolved
	}
	cmd := exec.CommandContext(ctx, path, "--proxy")
	out, err := cmd.Output()
	if err != nil {
		return SystemProxySnapshot{}, fmt.Errorf("endpointsec: read macOS system proxy: %w", err)
	}
	return parseScutilProxyOutput(string(out)), nil
}
