package daemon

import (
	"context"
	"github.com/nimiplatform/nimi/runtime/internal/grpcserver"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func newDaemonForTest(t *testing.T, cfg config.Config, logger *slog.Logger, version string) (*Daemon, error) {
	t.Helper()
	productControlRoot := filepath.Join(t.TempDir(), ".nimi")
	return newDaemon(cfg, logger, version, func(cfg *config.Config, state *health.State, logger *slog.Logger, version string) (*grpcserver.Server, error) {
		return grpcserver.NewNonProductionAtProductControlRoot(*cfg, state, logger, version, productControlRoot)
	})
}

func newTestDaemon(t *testing.T, logger *slog.Logger) *Daemon {
	t.Helper()
	daemon, err := newDaemonForTest(t, config.Config{
		LocalStatePath:      filepath.Join(t.TempDir(), "local-state.json"),
		IdempotencyCapacity: 32,
	}, logger, "test")
	if err != nil {
		t.Fatalf("create daemon: %v", err)
	}
	closeDaemonForTest(t, daemon)
	if svc := daemon.grpc.LocalService(); svc != nil {
		t.Cleanup(func() { svc.Close() })
	}
	return daemon
}

func closeDaemonForTest(t *testing.T, daemon *Daemon) {
	t.Helper()
	t.Cleanup(func() {
		if daemon == nil {
			return
		}
		_ = daemon.shutdown()
	})
}

func setDaemonTestHome(t *testing.T, homeDir string) {
	t.Helper()
	t.Setenv("HOME", homeDir)
	t.Setenv("USERPROFILE", homeDir)
	t.Setenv("NIMI_RUNTIME_CONNECTOR_STORE_PATH", filepath.Join(homeDir, ".nimi-connectors"))
	volume := filepath.VolumeName(homeDir)
	if volume == "" {
		volume = "C:"
	}
	homePath := strings.TrimPrefix(homeDir, volume)
	if homePath == "" {
		homePath = string(os.PathSeparator)
	}
	t.Setenv("HOMEDRIVE", volume)
	t.Setenv("HOMEPATH", homePath)
}

func newHealthyEngineManager(t *testing.T, kind engine.EngineKind, port int) *engine.Manager {
	t.Helper()
	manager, err := engine.NewManager(slog.New(slog.NewTextHandler(io.Discard, nil)), engine.ManagedRoots{Environments: t.TempDir(), Dependencies: t.TempDir()}, nil)
	if err != nil {
		t.Fatalf("create engine manager: %v", err)
	}
	supervisor := engine.NewSupervisor(engine.EngineConfig{Kind: kind, Port: port}, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	supervisor.SetStateForTesting(engine.StatusHealthy, time.Now())
	manager.SetSupervisorForTesting(kind, supervisor)
	return manager
}

// Lifecycle tests exercise owner startup and shutdown without opening network listeners.
func runDaemonOwners(ctx context.Context, d *Daemon) error {
	return d.run(ctx, 1, func(chan<- error) {}, nil, "in-process")
}
