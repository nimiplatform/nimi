//go:build darwin && cgo

package entrypoint

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"

	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/daemon"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

func runProductionDaemon(version string) (resultErr error) {
	defer func() {
		protectedlocal.ReportMacOSRuntimeStartupFailure(resultErr)
	}()
	unlock, err := acquireRuntimeInstanceLock()
	if err != nil {
		return err
	}
	defer unlock()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	signalCh := make(chan os.Signal, 2)
	signal.Notify(signalCh, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signalCh)
	go func() {
		select {
		case <-signalCh:
			cancel()
		case <-ctx.Done():
		}
	}()

	state, err := protectedlocal.OpenMacOSRuntimeSecurityState(ctx)
	if err != nil {
		return fmt.Errorf("open verified macOS Runtime security state: %w", err)
	}
	state.StartOwnerMonitor(ctx, cancel)
	stateOwnedByDaemon := false
	defer func() {
		if !stateOwnedByDaemon {
			_ = state.Close()
		}
	}()
	logger := newMacOSRuntimeLogger()
	// Package-level diagnostics log through the Runtime logger too.
	slog.SetDefault(logger)

	var reveals appstorage.AssetRevealViews
	if !state.SourceLocalDevelopment() {
		owner, err := appstorage.NewFinderViews(state.ServiceStatePath())
		if err != nil {
			logger.Warn("Finder preview initialization failed; continuing Runtime startup without Finder reveal views", "error", err)
		} else {
			defer func() {
				if closeErr := owner.Close(); closeErr != nil {
					logger.Warn("close Finder reveal views failed", "error", closeErr)
				}
			}()
			if owner.Recovered() {
				logger.Info("recovered stale Finder reveal handoffs during startup")
			}
			reveals = owner
		}
	}
	desktopListener, err := protectedlocal.OpenMacOSVerifiedDesktopListener(ctx, state)
	if err != nil {
		return fmt.Errorf("open verified macOS Desktop transport: %w", err)
	}
	defer func() { _ = desktopListener.Close() }()
	localAppListener, err := protectedlocal.OpenMacOSVerifiedLocalAppListener(ctx, state)
	if err != nil {
		return fmt.Errorf("open verified macOS local-app transport: %w", err)
	}
	defer func() { _ = localAppListener.Close() }()
	// The daemon must derive its one interactive user/audit-session partition
	// from an already verified Desktop connection. No console-user lookup or
	// caller-supplied account identifier enters protected service construction.
	if state.SourceLocalDevelopment() {
		logger.Info("waiting for Desktop connection", "status", "waiting-for-desktop")
	}
	connected, err := desktopListener.Prime(ctx, localAppListener)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return nil
		}
		return fmt.Errorf("verify initial macOS Desktop connection: %w", err)
	}
	if !connected {
		logger.Info("no pending Desktop connection; returning sockets to launchd", "status", "idle")
		return nil
	}
	logger.Info("Desktop connection verified; initializing Runtime", "status", "starting")
	cfg, err := loadMacOSProtectedRuntimeConfig(state.ServiceStatePath())
	if err != nil {
		return fmt.Errorf("load protected macOS Runtime configuration: %w", err)
	}
	var restartRequested atomic.Bool
	requestRestart := func() bool {
		if !restartRequested.CompareAndSwap(false, true) {
			return false
		}
		cancel()
		return true
	}
	runtimeDaemon, err := daemon.NewProtectedFromMacOSSecurityState(cfg, logger, version, state, requestRestart, reveals)
	if err != nil {
		return fmt.Errorf("construct protected macOS Runtime: %w", err)
	}
	stateOwnedByDaemon = true
	err = runtimeDaemon.RunProtectedWithLocalApp(ctx, desktopListener, localAppListener)
	if restartRequested.Load() {
		if err != nil && !errors.Is(err, context.Canceled) {
			return fmt.Errorf("macOS Runtime restart requested after shutdown failure: %w", err)
		}
		// Home's next verified socket connection activates the replacement.
		// The service has no boot/login launch or unconditional keep-alive.
		return fmt.Errorf("macOS Runtime restart requested")
	}
	return err
}
