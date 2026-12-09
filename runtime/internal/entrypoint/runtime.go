package entrypoint

import (
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeinstance"
	"strings"
)

// RunProductionDaemonFromArgs never promotes argv, environment, or user-writable
// configuration into production startup authority. The platform-specific
// bootstrap accepts only its fixed OS service definition.
func RunProductionDaemonFromArgs(_ string, args []string, version ...string) error {
	if len(args) != 0 {
		return fmt.Errorf(
			"%s: production Runtime startup does not accept argv controls",
			protectedlocal.ReasonProtectedLocalRuntimePrincipalRequired,
		)
	}
	runtimeVersion := "0.0.0-dev"
	if len(version) > 0 && strings.TrimSpace(version[0]) != "" {
		runtimeVersion = strings.TrimSpace(version[0])
	}
	return runProductionDaemon(runtimeVersion)
}

func acquireRuntimeInstanceLock() (func(), error) {
	release, err := runtimeinstance.AcquireLock()
	if err != nil {
		return nil, err
	}
	return func() { _ = release() }, nil
}
