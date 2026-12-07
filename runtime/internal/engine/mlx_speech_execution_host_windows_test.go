//go:build windows

package engine

func testExitedSupervisorProcessLifecycle() *supervisorProcessLifecycle {
	return &supervisorProcessLifecycle{exitConfirmed: true}
}
