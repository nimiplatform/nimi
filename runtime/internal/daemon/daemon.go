package daemon

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcserver"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	"github.com/nimiplatform/nimi/runtime/internal/httpserver"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	connectorservice "github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/videomedia"
)

// @nimi-authority: definition.nimi.runtime.service-operations.daemon-plane
// Daemon wires runtime servers and health state lifecycle.
type Daemon struct {
	cfg                     config.Config
	logger                  *slog.Logger
	state                   *health.State
	grpc                    *grpcserver.Server
	maintenance             *grpcserver.MaintenanceServer
	http                    *httpserver.Server
	protected               bool
	fixedService            bool
	protectedStateClose     func() error
	protectedStateCloseOnce sync.Once
	protectedStateCloseErr  error
	auditStore              *auditlog.Store
	engineMgr               *engine.Manager
	imageExecutionHost      *engine.ImageExecutionHost
	musicExecutionHost      *engine.MusicExecutionHost
	audioCppSpeechHost      *engine.AudioCppSpeechExecutionHost
	mlxSpeechHost           *engine.MLXSpeechExecutionHost
	videoExecutionHost      *engine.VideoExecutionHost
	documentExecutionHost   *engine.DocumentPageHost
	newEngineManager        func(logger *slog.Logger, roots engine.ManagedRoots, onState engine.StateChangeFunc) (*engine.Manager, error)
	startupStatusMu         sync.Mutex
	startupDegradedReason   string
	readyOnce               sync.Once
	readyCh                 chan struct{}
	shutdownOnce            sync.Once
	finishShutdownOnce      sync.Once
	shutdownErr             error
	shutdownDeadline        time.Time
	shutdownForceCtx        context.Context
	forceSupervisedStop     context.CancelFunc
	restartRequested        atomic.Bool
	productStopRequested    atomic.Bool
	productStop             <-chan struct{}
}

const (
	engineManagedImageBackend = engine.EngineKind("managed-image-backend")
	engineSidecar             = engine.EngineKind("sidecar")
	maxShutdownDrainWait      = 250 * time.Millisecond
)

// New wires the explicit non-production daemon surface. Production service
// startup must use NewProtected with OS-verified bindings.
func New(cfg config.Config, logger *slog.Logger, version string) (*Daemon, error) {
	if value := strings.TrimSpace(cfg.LocalStatePath); value != "" {
		if err := runtimeSetenv("NIMI_RUNTIME_LOCAL_STATE_PATH", value); err != nil {
			return nil, fmt.Errorf("set NIMI_RUNTIME_LOCAL_STATE_PATH: %w", err)
		}
	}
	return newDaemon(cfg, logger, version, func(cfg *config.Config, state *health.State, logger *slog.Logger, version string) (*grpcserver.Server, error) {
		return grpcserver.NewNonProduction(*cfg, state, logger, version)
	})
}

// NewNonProductionAtProductControlRoot preserves the ordinary non-production
// Runtime while allowing direct owner tests to bind an isolated Product
// Control directory instead of reading the interactive user's data.
func NewNonProductionAtProductControlRoot(cfg config.Config, logger *slog.Logger, version string, productControlRoot string) (*Daemon, error) {
	if value := strings.TrimSpace(cfg.LocalStatePath); value != "" {
		if err := runtimeSetenv("NIMI_RUNTIME_LOCAL_STATE_PATH", value); err != nil {
			return nil, fmt.Errorf("set NIMI_RUNTIME_LOCAL_STATE_PATH: %w", err)
		}
	}
	return newDaemon(cfg, logger, version, func(cfg *config.Config, state *health.State, logger *slog.Logger, version string) (*grpcserver.Server, error) {
		return grpcserver.NewNonProductionAtProductControlRoot(*cfg, state, logger, version, productControlRoot)
	})
}

// NewProtected wires a production daemon only from OS-verified service
// bindings. Unlike New, it never publishes the protected state root through
// process environment state.
func NewProtected(cfg config.Config, logger *slog.Logger, version string, bindings grpcserver.ProtectedServiceBindings) (*Daemon, error) {
	cfg.LocalStatePath = filepath.Join(filepath.Clean(strings.TrimSpace(bindings.ServiceStateRoot)), "runtime", "local-state.json")
	d, err := newDaemon(cfg, logger, version, func(cfg *config.Config, state *health.State, logger *slog.Logger, version string) (*grpcserver.Server, error) {
		return grpcserver.NewProtectedService(cfg, state, logger, version, bindings)
	})
	if err != nil {
		return nil, err
	}
	d.protected = true
	d.fixedService = !bindings.PerUserRuntime
	return d, nil
}

// ProtectedRuntimeResources carries the already-verified security state that
// owns the protected-local ledger and native transport. The daemon takes over
// its closure only after the protected gRPC server has been constructed.
type ProtectedRuntimeResources struct {
	Bindings grpcserver.ProtectedServiceBindings
	Close    func() error
}

// NewProtectedWithResources gives a protected Runtime ownership of its
// already-verified OS security state. If protected server construction fails,
// the state is closed before the failure is returned; after construction,
// shutdown closes it exactly once after all Runtime services stop using it.
func NewProtectedWithResources(cfg config.Config, logger *slog.Logger, version string, resources ProtectedRuntimeResources) (*Daemon, error) {
	if resources.Close == nil {
		return nil, fmt.Errorf("protected Runtime security-state closer is required")
	}
	requestRestart := resources.Bindings.RuntimeRestartRequester
	var d *Daemon
	var lifecycleMu sync.Mutex
	lifecycleAccepted := false
	productStop := make(chan struct{})
	resources.Bindings.RuntimeStopRequester = func() bool {
		lifecycleMu.Lock()
		defer lifecycleMu.Unlock()
		if lifecycleAccepted {
			return false
		}
		lifecycleAccepted = true
		d.productStopRequested.Store(true)
		close(productStop)
		return true
	}
	if requestRestart != nil {
		resources.Bindings.RuntimeRestartRequester = func() bool {
			lifecycleMu.Lock()
			defer lifecycleMu.Unlock()
			if lifecycleAccepted {
				return false
			}
			// Mark before notifying the external service owner: its requester may
			// wake the shutdown loop before this callback returns.
			if d != nil {
				d.restartRequested.Store(true)
			}
			if !requestRestart() {
				if d != nil {
					d.restartRequested.Store(false)
				}
				return false
			}
			lifecycleAccepted = true
			return true
		}
	}
	var err error
	d, err = NewProtected(cfg, logger, version, resources.Bindings)
	if err != nil {
		var maintenance *grpcserver.MaintenanceRequiredError
		if errors.As(err, &maintenance) && maintenance.Maintenance != nil {
			// The verified security state stays owned: the maintenance surface
			// is served on the same Desktop transport until restart.
			d = newMaintenanceDaemon(cfg, logger, maintenance.Maintenance, resources.Close)
			d.productStop = productStop
			return d, nil
		}
		if closeErr := resources.Close(); closeErr != nil {
			return nil, errors.Join(err, fmt.Errorf("close protected Runtime security state after construction failure: %w", closeErr))
		}
		return nil, err
	}
	d.productStop = productStop
	d.protectedStateClose = resources.Close
	return d, nil
}

// NewProtectedFromWindowsSecurityState converts the opaque, verified Windows
// service capability into the only custody/session bindings accepted by the
// protected Runtime. It never accepts a state root, account partition, secret
// store, or session authority from configuration or a caller-provided path.
func NewProtectedFromWindowsSecurityState(cfg config.Config, logger *slog.Logger, version string, state *protectedlocal.WindowsRuntimeSecurityState, requestRestart func() bool) (*Daemon, error) {
	if state == nil {
		return nil, fmt.Errorf("verified Windows Runtime security state is required")
	}
	if state.SourceLocalDevelopment() {
		return newProtectedFromWindowsSourceLocalDevelopmentState(cfg, logger, version, state, requestRestart)
	}
	fail := func(err error) (*Daemon, error) {
		if closeErr := state.Close(); closeErr != nil {
			return nil, errors.Join(err, fmt.Errorf("close Windows Runtime security state after binding failure: %w", closeErr))
		}
		return nil, err
	}
	stateRoot := strings.TrimSpace(state.ServiceStatePath())
	secrets := state.BinarySecrets()
	sessions := state.DesktopSessions()
	if stateRoot == "" || state.Ledger() == nil || secrets == nil || sessions == nil {
		return fail(fmt.Errorf("complete verified Windows Runtime security state is required"))
	}
	serviceDataRoot, err := resolveProtectedServiceDataRoot(stateRoot, cfg.LocalStatePath)
	if err != nil {
		return fail(err)
	}
	accountPartition := strings.TrimSpace(state.DesktopIdentity().AccountPartition())
	if accountPartition == "" {
		return fail(fmt.Errorf("verified Windows Desktop account partition is required"))
	}
	localOSUserIdentity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID(state.DesktopIdentity().UserSID())
	if err != nil {
		return fail(fmt.Errorf("validate Windows interactive-user identity: %w", err))
	}
	productControlRoot, err := grpcserver.ResolveProtectedProductControlRoot(localOSUserIdentity)
	if err != nil {
		return fail(fmt.Errorf("resolve fixed Windows Product Control root: %w", err))
	}
	accountCustody, err := accountservice.NewProtectedBinaryCustody(secrets)
	if err != nil {
		return fail(fmt.Errorf("adapt Windows protected account custody: %w", err))
	}
	connectorSecrets, err := connectorservice.NewProtectedBinarySecretStore(secrets)
	if err != nil {
		return fail(fmt.Errorf("adapt Windows protected connector custody: %w", err))
	}
	localDevelopmentVerifier, err := protectedlocal.NewWindowsLocalDevelopmentProcessVerifierWithCarrierResolver(state.DesktopIdentity(), state.ManagedWebCarrierResolver())
	if err != nil {
		return fail(fmt.Errorf("construct Windows local-development process verifier: %w", err))
	}
	platformBundledAppsRoot, err := protectedPlatformAppResourceBindings()
	if err != nil {
		return fail(fmt.Errorf("resolve protected Platform app resources: %w", err))
	}
	return NewProtectedWithResources(cfg, logger, version, ProtectedRuntimeResources{
		Bindings: grpcserver.ProtectedServiceBindings{
			ServiceStateRoot:                 serviceDataRoot,
			ProductControlRoot:               productControlRoot,
			LocalDevelopmentConsentStorePath: filepath.Join(stateRoot, "local-development.db"),
			PlatformBundledAppsRoot:          platformBundledAppsRoot,
			PrimarySecrets:                   secrets,
			AccountCustody:                   accountCustody,
			AccountPartition:                 accountPartition,
			AccountRealmBaseURL:              cfg.AccountRealmBaseURL,
			AccountRealmRealtimeURL:          cfg.AccountRealmRealtimeURL,
			AccountAuthorizationURL:          cfg.AccountAuthorizationURL,
			AccountTokenURL:                  cfg.AccountTokenURL,
			LocalOSUserIdentity:              localOSUserIdentity,
			RuntimeServiceSID:                state.RuntimeServiceSID(),
			ConnectorSecrets:                 connectorSecrets,
			DesktopSessions:                  sessions,
			LocalAppLaunches:                 state.LocalAppLaunches(),
			LocalDevelopmentVerifier:         localDevelopmentVerifier,
			ManagedWebCarrierResolver:        state.ManagedWebCarrierResolver(),
			RuntimeRestartRequester:          requestRestart,
			PeerRejections:                   state,
		},
		Close: state.Close,
	})
}

func newProtectedFromWindowsSourceLocalDevelopmentState(cfg config.Config, logger *slog.Logger, version string, state *protectedlocal.WindowsRuntimeSecurityState, requestRestart func() bool) (*Daemon, error) {
	fail := func(err error) (*Daemon, error) {
		if closeErr := state.Close(); closeErr != nil {
			return nil, errors.Join(err, fmt.Errorf("close Windows source Runtime security state after binding failure: %w", closeErr))
		}
		return nil, err
	}
	stateRoot := strings.TrimSpace(state.ServiceStatePath())
	secrets := state.BinarySecrets()
	sessions := state.DesktopSessions()
	directLaunches := state.DirectLocalAppLaunches()
	userSID := strings.TrimSpace(state.RuntimeUserSID())
	if stateRoot == "" || state.Ledger() == nil || secrets == nil || sessions == nil || !sessions.Direct() ||
		directLaunches == nil || userSID == "" || requestRestart == nil {
		return fail(fmt.Errorf("complete current-user Windows Runtime security state is required"))
	}
	serviceDataRoot, err := resolveProtectedServiceDataRoot(stateRoot, cfg.LocalStatePath)
	if err != nil {
		return fail(err)
	}
	accountPartition := strings.TrimSpace(state.DesktopIdentity().AccountPartition())
	if accountPartition == "" {
		return fail(fmt.Errorf("verified Windows Desktop account partition is required"))
	}
	localOSUserIdentity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID(userSID)
	if err != nil {
		return fail(fmt.Errorf("validate Windows current-user identity: %w", err))
	}
	productControlRoot := filepath.Join(stateRoot, ".nimi")
	if err := os.MkdirAll(productControlRoot, 0o700); err != nil {
		return fail(fmt.Errorf("create current-user Windows Product Control root: %w", err))
	}
	accountCustody, err := accountservice.NewProtectedBinaryCustody(secrets)
	if err != nil {
		return fail(fmt.Errorf("adapt Windows current-user account custody: %w", err))
	}
	connectorSecrets, err := connectorservice.NewProtectedBinarySecretStore(secrets)
	if err != nil {
		return fail(fmt.Errorf("adapt Windows current-user connector custody: %w", err))
	}
	platformBundledAppsRoot, err := protectedPlatformAppResourceBindings()
	if err != nil {
		return fail(fmt.Errorf("resolve Windows source Platform app resources: %w", err))
	}
	return NewProtectedWithResources(cfg, logger, version, ProtectedRuntimeResources{
		Bindings: grpcserver.ProtectedServiceBindings{
			ServiceStateRoot: serviceDataRoot, ProductControlRoot: productControlRoot,
			LocalDevelopmentConsentStorePath: filepath.Join(serviceDataRoot, "runtime", "local-development.db"),
			PlatformBundledAppsRoot:          platformBundledAppsRoot,
			PrimarySecrets:                   secrets,
			AccountCustody:                   accountCustody, AccountPartition: accountPartition,
			AccountRealmBaseURL: cfg.AccountRealmBaseURL, AccountRealmRealtimeURL: cfg.AccountRealmRealtimeURL, AccountAuthorizationURL: cfg.AccountAuthorizationURL,
			AccountTokenURL: cfg.AccountTokenURL, LocalOSUserIdentity: localOSUserIdentity,
			ConnectorSecrets: connectorSecrets, DesktopSessions: sessions,
			DirectLocalAppLaunches: directLaunches, PerUserRuntime: true,
			SourceLocalDevelopment:  true,
			RuntimeRestartRequester: requestRestart,
		},
		Close: state.Close,
	})
}

func resolveProtectedServiceDataRoot(securityStateRoot, localStatePath string) (string, error) {
	securityStateRoot = filepath.Clean(strings.TrimSpace(securityStateRoot))
	localStatePath = filepath.Clean(strings.TrimSpace(localStatePath))
	if !filepath.IsAbs(securityStateRoot) || !filepath.IsAbs(localStatePath) {
		return "", fmt.Errorf("protected Runtime data paths must be absolute")
	}
	dataRoot := filepath.Dir(filepath.Dir(localStatePath))
	relative, err := filepath.Rel(securityStateRoot, dataRoot)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("protected Runtime data root escapes the verified service root")
	}
	return dataRoot, nil
}

type grpcServerConstructor func(*config.Config, *health.State, *slog.Logger, string) (*grpcserver.Server, error)

func newDaemon(cfg config.Config, logger *slog.Logger, version string, newGRPCServer grpcServerConstructor) (*Daemon, error) {
	state := health.NewState()
	grpcServer, err := newGRPCServer(&cfg, state, logger, version)
	if err != nil {
		return nil, err
	}
	if localSvc := grpcServer.LocalService(); localSvc != nil {
		if agentSvc := grpcServer.AgentService(); agentSvc != nil {
			agentSvc.SetMachineLocalExecutionResolver(localSvc)
		}
		if aiSvc := grpcServer.AIService(); aiSvc != nil {
			aiSvc.SetLocalExecutionResolver(localSvc)
		}
	}
	d := &Daemon{
		cfg:              cfg,
		logger:           logger,
		state:            state,
		grpc:             grpcServer,
		auditStore:       nil,
		newEngineManager: engine.NewManager,
		readyCh:          make(chan struct{}),
	}
	d.http = httpserver.New(
		cfg.HTTPAddr,
		state,
		logger,
	)
	return d, nil
}

type daemonServerStarter func(chan<- error)
type daemonServerStopper func()

// Run starts the explicit non-production daemon surface. Production Runtime
// instances must use RunProtected with a verified native Desktop carrier.
func (d *Daemon) Run(ctx context.Context) error {
	if d == nil {
		return fmt.Errorf("Runtime daemon is required")
	}
	if d.protected {
		return fmt.Errorf("%s: protected Runtime requires a verified native Desktop listener", protectedlocal.ReasonProtectedLocalTransportUnsupported)
	}
	return d.run(ctx, 2, func(errCh chan<- error) {
		go func() { errCh <- d.grpc.Serve() }()
		go func() { errCh <- d.http.Serve() }()
	}, nil, "ordinary-local")
}

// RunProtected starts a production Runtime only through the native listener
// that has already verified the Desktop process. It never opens ordinary TCP
// gRPC or HTTP listeners.
func (d *Daemon) RunProtected(ctx context.Context, listener net.Listener) error {
	if d == nil {
		return fmt.Errorf("Runtime daemon is required")
	}
	if !d.protected {
		return fmt.Errorf("%s: verified native Desktop transport requires a protected Runtime", protectedlocal.ReasonProtectedLocalTransportUnsupported)
	}
	if listener == nil {
		return fmt.Errorf("%s: protected Runtime requires a verified native Desktop listener", protectedlocal.ReasonProtectedLocalTransportUnsupported)
	}
	if d.maintenance != nil {
		return d.runMaintenance(ctx, listener, nil)
	}
	return d.run(ctx, 1, func(errCh chan<- error) {
		go func() { errCh <- d.grpc.ServeVerifiedNativeDesktop(listener) }()
	}, func() { _ = listener.Close() }, "verified-native-desktop")
}

// RunProtectedWithLocalApp starts both independently verified native
// transports. Production Windows entrypoints use this path; platforms without
// an admitted local-app carrier remain on RunProtected and fail local-app RPCs
// closed.
func (d *Daemon) RunProtectedWithLocalApp(ctx context.Context, desktopListener, localAppListener net.Listener) error {
	if d == nil {
		return fmt.Errorf("Runtime daemon is required")
	}
	if !d.protected || desktopListener == nil || localAppListener == nil {
		return fmt.Errorf("%s: protected Runtime requires verified Desktop and local-app listeners", protectedlocal.ReasonProtectedLocalTransportUnsupported)
	}
	if d.maintenance != nil {
		return d.runMaintenance(ctx, desktopListener, localAppListener)
	}
	return d.run(ctx, 2, func(errCh chan<- error) {
		go func() { errCh <- d.grpc.ServeVerifiedNativeDesktop(desktopListener) }()
		go func() { errCh <- d.grpc.ServeVerifiedNativeLocalApp(localAppListener) }()
	}, func() {
		_ = localAppListener.Close()
		_ = desktopListener.Close()
	}, "verified-native-desktop-and-local-app")
}

// WaitReady blocks until the daemon has completed its serving-state transition
// to READY or the caller cancels the wait.
func (d *Daemon) WaitReady(ctx context.Context) error {
	if d == nil || d.readyCh == nil {
		return fmt.Errorf("Runtime daemon readiness is unavailable")
	}
	if ctx == nil {
		return fmt.Errorf("Runtime readiness context is required")
	}
	select {
	case <-d.readyCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (d *Daemon) run(ctx context.Context, serverCount int, startServers daemonServerStarter, stopServers daemonServerStopper, transport string) error {
	if ctx == nil {
		return fmt.Errorf("Runtime context is required")
	}
	if serverCount <= 0 || startServers == nil {
		return fmt.Errorf("Runtime server starter is required")
	}
	var stopOnce sync.Once
	stop := func() {
		if stopServers != nil {
			stopOnce.Do(stopServers)
		}
	}
	defer stop()
	d.auditStore = d.grpc.AuditStore()
	d.setServingStatus(health.StatusStarting, "booting")
	backgroundCtx, cancelBackground := context.WithCancel(context.Background())
	defer cancelBackground()
	var backgroundWG sync.WaitGroup
	finish := func() error {
		d.BeginShutdown()
		cancelBackground()
		drained := make(chan struct{})
		go func() {
			backgroundWG.Wait()
			close(drained)
		}()
		return d.shutdownAfterBackground(drained)
	}
	backgroundWG.Add(1)
	go func() {
		defer backgroundWG.Done()
		d.sampleRuntimeResource(backgroundCtx)
	}()
	errCh := make(chan error, serverCount)
	startServers(errCh)
	// Supervised engines may download or repair native dependencies. Keep that
	// work outside the runtime readiness path and project failures through
	// degraded health/provider detail instead of holding the daemon in STARTING.
	backgroundWG.Add(1)
	go func() {
		defer backgroundWG.Done()
		d.startSupervisedEngines(backgroundCtx)
	}()
	startupDegradedReason := d.consumeStartupDegradedReason()
	d.setServingStatus(health.StatusReady, "ready")
	d.readyOnce.Do(func() { close(d.readyCh) })
	if agentSvc := d.grpc.AgentService(); agentSvc != nil {
		if err := agentSvc.StartLifeFrameLoop(backgroundCtx); err != nil {
			if shutdownErr := finish(); shutdownErr != nil {
				return fmt.Errorf("start runtime-agent life-frame loop: %w (shutdown: %v)", err, shutdownErr)
			}
			return fmt.Errorf("start runtime-agent life-frame loop: %w", err)
		}
	}
	if d.protected {
		d.logger.Info("runtime ready", "status", "ready", "transport", transport)
	} else {
		d.logger.Info("runtime ready", "status", "ready", "grpc_addr", d.cfg.GRPCAddr, "http_addr", d.cfg.HTTPAddr)
	}
	if startupDegradedReason != "" {
		d.transitionToDegraded(startupDegradedReason)
		d.logger.Warn("runtime started in degraded state", "reason", startupDegradedReason)
	}
	backgroundWG.Add(1)
	go func() {
		defer backgroundWG.Done()
		if aiSvc := d.grpc.AIService(); aiSvc != nil {
			aiSvc.RunVoiceAssetDeleteReconciliationLoop(backgroundCtx)
		}
	}()
	backgroundWG.Add(1)
	go func() {
		defer backgroundWG.Done()
		if aiSvc := d.grpc.AIService(); aiSvc != nil {
			aiSvc.RunScenarioJobRetentionLoop(backgroundCtx)
		}
	}()
	var serveErr error
	remainingServers := serverCount
waitForShutdown:
	for remainingServers > 0 {
		select {
		case <-d.productStop:
			break waitForShutdown
		case <-ctx.Done():
			break waitForShutdown
		case err := <-errCh:
			remainingServers--
			if err == nil {
				d.logger.Warn("runtime server exited without error before shutdown")
				continue
			}
			serveErr = err
			d.logger.Error("runtime server exited with error", "error", err)
			break waitForShutdown
		}
	}
	shutdownErr := finish()
	if serveErr != nil {
		if shutdownErr != nil {
			return fmt.Errorf("serve error: %w (shutdown: %v)", serveErr, shutdownErr)
		}
		return serveErr
	}
	return shutdownErr
}

// BeginShutdown freezes the budget at the first accepted stop. Platform
// hosts use this same deadline to supervise the daemon's actual exit.
// @nimi-authority: rule.nimi.runtime.service-operations.r057
func (d *Daemon) BeginShutdown() time.Time {
	d.shutdownOnce.Do(func() {
		d.startupStatusMu.Lock()
		defer d.startupStatusMu.Unlock()
		d.shutdownDeadline = time.Now().Add(d.shutdownBudget())
		d.shutdownForceCtx, d.forceSupervisedStop = context.WithCancel(context.Background())
		if d.grpc != nil {
			if d.restartRequested.Load() {
				if aiSvc := d.grpc.AIService(); aiSvc != nil {
					aiSvc.BeginRuntimeRestart()
				}
			}
			d.grpc.BeginShutdown()
		}
		d.state.SetStatus(health.StatusStopping, "shutting down")
		if d.grpc != nil {
			d.grpc.SyncServingState()
		}
	})
	return d.shutdownDeadline
}

func (d *Daemon) shutdownBudget() time.Duration {
	if d.cfg.ShutdownTimeout > 0 {
		return d.cfg.ShutdownTimeout
	}
	return config.DefaultShutdownTimeout
}

func (d *Daemon) shutdown() error {
	return d.shutdownAfterBackground(nil)
}

func (d *Daemon) shutdownAfterBackground(background <-chan struct{}) error {
	d.finishShutdownOnce.Do(func() { d.shutdownErr = d.finishShutdown(background) })
	return d.shutdownErr
}

func (d *Daemon) finishShutdown(background <-chan struct{}) error {
	deadline := d.BeginShutdown()
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	defer d.forceSupervisedStop()
	forceAt := deadline.Add(-min(d.shutdownBudget()/10, maxShutdownDrainWait))
	drainCtx, cancelDrain := context.WithDeadline(ctx, forceAt)
	defer cancelDrain()
	engineForceCtx, cancelEngineForce := context.WithDeadline(d.shutdownForceCtx, forceAt)
	defer cancelEngineForce()

	enginesDone := make(chan error, 1)
	go func() {
		if background != nil {
			select {
			case <-background:
			case <-ctx.Done():
				enginesDone <- fmt.Errorf("stop Runtime background work: %w", ctx.Err())
				return
			}
		}
		enginesDone <- d.stopSupervisedEngines(ctx, engineForceCtx, "stopping supervised engines")
	}()
	httpDone := make(chan error, 1)
	go func() { httpDone <- d.http.Shutdown(ctx) }()
	waitDependencies := func() error {
		var errs []error
		for _, done := range []<-chan error{enginesDone, httpDone} {
			select {
			case err := <-done:
				errs = append(errs, err)
			case <-ctx.Done():
				return errors.Join(append(errs, ctx.Err())...)
			}
		}
		return errors.Join(errs...)
	}
	result := d.grpc.StopWithin(ctx, drainCtx, waitDependencies, func(result grpcserver.StopResult) {
		appendShutdownAudit(ctx, d.auditStore, result)
	})
	if result.Err == nil {
		result.Err = d.closeProtectedStateWithin(ctx)
	}
	if result.Err != nil {
		d.logger.Warn("runtime shutdown incomplete", "error", result.Err, "forced_transport_stop", result.Shutdown.Forced)
		d.state.SetStatus(health.StatusStopped, "shutdown incomplete")
		return fmt.Errorf("shutdown runtime: %w", result.Err)
	}
	logShutdownSummary(d.logger, result.Shutdown)
	d.state.SetStatus(health.StatusStopped, "stopped")
	return nil
}

func (d *Daemon) closeProtectedStateWithin(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if d.protectedStateClose == nil {
		return nil
	}
	done := make(chan error, 1)
	go func() { done <- d.closeProtectedState() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return fmt.Errorf("close protected Runtime state: %w", ctx.Err())
	}
}

func (d *Daemon) closeProtectedState() error {
	if d == nil {
		return nil
	}
	d.protectedStateCloseOnce.Do(func() {
		if d.protectedStateClose != nil {
			d.protectedStateCloseErr = d.protectedStateClose()
		}
	})
	return d.protectedStateCloseErr
}
func (d *Daemon) EmergencyStopSupervisedEngines() {
	d.BeginShutdown()
	d.forceSupervisedStop()
}

// The engine manager escalates at forceCtx. Unsettled Hosts keep their
// ownership until the process exits, which also triggers their owner guards.
func (d *Daemon) stopSupervisedEngines(ctx, forceCtx context.Context, reason string) error {
	d.logger.Info(reason)
	var stopping []<-chan error
	stopHost := func(name string, stop func() error) {
		done := make(chan error, 1)
		stopping = append(stopping, done)
		go func() {
			err := stop()
			if err != nil {
				err = fmt.Errorf("stop %s: %w", name, err)
			}
			done <- err
		}()
	}
	if d.imageExecutionHost != nil {
		stopHost("image execution host", d.imageExecutionHost.Stop)
	}
	if d.musicExecutionHost != nil {
		stopHost("music execution host", d.musicExecutionHost.Stop)
	}
	if d.audioCppSpeechHost != nil {
		stopHost("audio.cpp speech execution host", d.audioCppSpeechHost.Stop)
	}
	if d.mlxSpeechHost != nil {
		stopHost("MLX speech execution host", d.mlxSpeechHost.Stop)
	}
	if d.videoExecutionHost != nil {
		stopHost("video execution host", d.videoExecutionHost.Stop)
	}
	if d.documentExecutionHost != nil {
		stopHost("document execution host", d.documentExecutionHost.Stop)
	}
	if d.engineMgr != nil {
		stopHost("managed engines", func() error { return d.engineMgr.StopAllWithin(ctx, forceCtx) })
	}
	var errs []error
	for _, done := range stopping {
		select {
		case err := <-done:
			errs = append(errs, err)
		case <-ctx.Done():
			return errors.Join(append(errs, fmt.Errorf("supervised Hosts still stopping at the Runtime deadline: %w", ctx.Err()))...)
		}
	}
	return errors.Join(errs...)
}

func (d *Daemon) sampleRuntimeResource(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	previous, cpu := time.Now(), runtimeCPUTime()
	var vram int64
	var nextGPU time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			if !now.Before(nextGPU) {
				vram = runtimeVRAMBytes()
				nextGPU = now.Add(5 * time.Second)
			}
			current := runtimeCPUTime()
			var milli int64
			if elapsed := now.Sub(previous); elapsed > 0 && current >= cpu && cpu > 0 {
				milli = int64(1000 * float64(current-cpu) / float64(elapsed))
			}
			previous, cpu = now, current
			var ms runtime.MemStats
			runtime.ReadMemStats(&ms)
			d.state.SetResource(milli, int64(ms.Alloc), vram)
		}
	}
}
func logShutdownSummary(logger *slog.Logger, summary grpcserver.ShutdownSummary) {
	if logger == nil {
		return
	}
	if summary.StartedAt.IsZero() {
		return
	}
	if summary.Forced {
		logger.Warn("runtime shutdown required gRPC force stop",
			"duration", summary.Duration,
			"active_methods", summary.ActiveByMethod,
			"cancelled_methods", summary.CancelledByMethod,
			"remaining_methods", summary.RemainingByMethod,
		)
		return
	}
	logger.Info("runtime shutdown completed",
		"duration", summary.Duration,
		"active_methods", summary.ActiveByMethod,
		"cancelled_methods", summary.CancelledByMethod,
	)
}
func (d *Daemon) setDegradedStatus(reason string) {
	trimmedReason := strings.TrimSpace(reason)
	if trimmedReason == "" {
		trimmedReason = "degraded"
	}
	snapshot := d.state.Snapshot()
	if snapshot.Status == health.StatusStarting {
		d.startupStatusMu.Lock()
		if d.startupDegradedReason == "" {
			d.startupDegradedReason = trimmedReason
		}
		d.startupStatusMu.Unlock()
		return
	}
	d.transitionToDegraded(trimmedReason)
}
func (d *Daemon) transitionToDegraded(reason string) {
	d.setServingStatus(health.StatusDegraded, reason)
}

func (d *Daemon) setServingStatus(status health.Status, reason string) {
	d.startupStatusMu.Lock()
	defer d.startupStatusMu.Unlock()
	if !d.shutdownDeadline.IsZero() {
		return
	}
	d.state.SetStatus(status, reason)
	d.grpc.SyncServingState()
}
func (d *Daemon) consumeStartupDegradedReason() string {
	d.startupStatusMu.Lock()
	defer d.startupStatusMu.Unlock()
	reason := strings.TrimSpace(d.startupDegradedReason)
	d.startupDegradedReason = ""
	return reason
}
func (d *Daemon) startSupervisedEngines(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	svc := d.grpc.LocalService()
	d.logger.Info("initializing Runtime-owned local execution hosts",
		"llama_enabled", d.cfg.EngineLlamaEnabled,
		"llama_version", strings.TrimSpace(d.cfg.EngineLlamaVersion),
		"llama_port", d.cfg.EngineLlamaPort,
	)
	onState := func(kind engine.EngineKind, status engine.EngineStatus, detail string) {
		d.onEngineStateChange(string(kind), string(status), detail)
		if svc != nil && status == engine.StatusStopped {
			// Stop can be called from cleanup while its metadata mutex is held.
			// Re-enter only after returning to the supervisor's ordinary owner.
			go svc.RetryModelAssetCleanupAfterHostExit()
		}
	}
	managerFactory := d.newEngineManager
	if managerFactory == nil {
		managerFactory = engine.NewManager
	}
	// The engine manager installs native engine packages, the managed Python
	// environment, the uv tool, and venvs strictly under the K-CFG-018
	// data-plane roots resolved from the user-selected data root. When the
	// config carries no resolved data root the managed install fails closed
	// rather than falling back to a home-directory tree. (K-CFG-018, K-LENG-004)
	engineRoots := engine.ManagedRoots{
		FixedService: d.fixedService,
		PrivateState: filepath.Dir(d.cfg.LocalStatePath),
		Environments: strings.TrimSpace(d.cfg.ManagedRoots.Environments),
		Dependencies: strings.TrimSpace(d.cfg.ManagedRoots.Dependencies),
		RegistryPath: d.cfg.EngineRegistryPath,
	}
	// The llama flag requests only private manager setup used later by
	// ExecutionHost; it never materializes a package, bootstraps a model, or
	// creates an ambient provider route.
	engineWorkRequested := d.cfg.EngineLlamaEnabled || d.cfg.EngineSpeechEnabled
	mgr, err := managerFactory(d.logger, engineRoots, onState)
	if ctx.Err() != nil {
		if mgr != nil {
			_ = mgr.StopAll(ctx)
		}
		return
	}
	if err != nil {
		// Runtime core readiness is independent from local environment
		// materializers (K-LENG-028). When no engine work is requested, a
		// missing data root must not degrade the daemon; engine RPCs fail
		// closed individually until product setup records a data root.
		if !engineWorkRequested {
			d.logger.Warn("engine manager unavailable; deferring engine setup", "error", err)
			return
		}
		d.logger.Error("create engine manager failed", "error", err)
		reason := fmt.Sprintf("engine manager init failed (%v)", err)
		d.setDegradedStatus(reason)
		appendStartupFailureAudit(d.auditStore, reason)
		return
	}
	d.engineMgr = mgr
	if localStatePath := strings.TrimSpace(d.cfg.LocalStatePath); filepath.IsAbs(localStatePath) {
		mgr.SetRuntimeWorkRoot(filepath.Join(filepath.Dir(localStatePath), "engine-work"))
	}
	if aiSvc := d.grpc.AIService(); aiSvc != nil {
		var modelAssetHosts []localexecution.ModelAssetHostRetirer
		if llamaConfig, enabled := llamaExecutionHostConfig(d.cfg); enabled {
			llamaHost, hostErr := engine.NewExecutionHostWithLlamaConfig(mgr, d.logger, llamaConfig)
			if hostErr != nil {
				d.logger.Error("create llama execution host failed", "error", hostErr)
				reason := fmt.Sprintf("llama execution host init failed (%v)", hostErr)
				d.setDegradedStatus(reason)
				appendStartupFailureAudit(d.auditStore, reason)
			} else {
				aiSvc.SetLocalTextExecutionHost(llamaHost)
				modelAssetHosts = append(modelAssetHosts, llamaHost)
				d.logger.Info("llama execution host configured",
					"version", llamaConfig.Version,
					"port", llamaConfig.Port,
				)
			}
		}
		d.imageExecutionHost = engine.NewImageExecutionHost(mgr, d.logger, engine.ImageExecutionHostConfig{
			PackageSource: strings.TrimSpace(d.cfg.EngineManagedImageBackendSource),
		})
		aiSvc.SetLocalImageExecutionHost(d.imageExecutionHost)
		visionHost := engine.NewVisionExecutionHost(mgr)
		annotationHost := engine.NewTextAnnotationExecutionHost(mgr)
		speakerHost := engine.NewSpeakerEmbeddingExecutionHost(mgr)
		aiSvc.SetLocalSpeakerEmbeddingExecutionHost(speakerHost)
		modelAssetHosts = append(modelAssetHosts, speakerHost)
		faceSwapHost := engine.NewFaceSwapExecutionHost(mgr)
		d.documentExecutionHost = engine.NewDocumentPageHost(mgr)
		aiSvc.SetLocalVisionExecutionHost(visionHost)
		aiSvc.SetLocalDocumentExecutionHost(d.documentExecutionHost)
		aiSvc.SetLocalTextAnnotationExecutionHost(annotationHost)
		aiSvc.SetLocalFaceSwapExecutionHost(faceSwapHost)
		aiSvc.SetLocalUpscaleExecutionHost(engine.NewUpscaleExecutionHost(mgr, svc.ResolveMediaCodecDependency))
		modelAssetHosts = append(modelAssetHosts, d.imageExecutionHost, visionHost, d.documentExecutionHost, annotationHost, faceSwapHost)
		decisionHost := engine.NewTextDecisionExecutionHost(mgr)
		aiSvc.SetLocalTextDecisionExecutionHost(decisionHost)
		modelAssetHosts = append(modelAssetHosts, decisionHost)
		d.musicExecutionHost = engine.NewMusicExecutionHost(d.logger)
		d.musicExecutionHost.SetModelProofManager(mgr)
		aiSvc.SetLocalMusicExecutionHost(d.musicExecutionHost)
		modelAssetHosts = append(modelAssetHosts, d.musicExecutionHost)
		d.videoExecutionHost = engine.NewVideoExecutionHost(mgr, d.logger, engine.VideoExecutionHostConfig{
			PackageSource: strings.TrimSpace(d.cfg.EngineManagedImageBackendSource),
		})
		aiSvc.SetLocalVideoExecutionHost(d.videoExecutionHost)
		modelAssetHosts = append(modelAssetHosts, d.videoExecutionHost)
		if svc != nil {
			speechHost := engine.NewSpeechExecutionHost(svc, d.cfg.EngineSpeechPort, 0)
			speechHost.SetModelProofManager(mgr)
			d.audioCppSpeechHost = engine.NewAudioCppSpeechExecutionHost(d.logger)
			d.audioCppSpeechHost.SetModelProofManager(mgr)
			speechHost.SetAudioCppExecutionHost(d.audioCppSpeechHost)
			if speechHost != nil && runtime.GOOS == "darwin" && runtime.GOARCH == "arm64" {
				trust, err := engine.RuntimeMLXBundleTrustConfig()
				if err == nil {
					d.mlxSpeechHost, err = engine.NewMLXSpeechExecutionHost(engine.MLXSpeechHostConfig{
						TrustConfig: trust, WorkRoot: filepath.Join(filepath.Dir(d.cfg.LocalStatePath), "engine-work", "mlx"), Logger: d.logger, Manager: mgr,
					})
				}
				if err != nil {
					d.logger.Warn("VoxCPM2 MLX execution unavailable", "error", err)
				} else {
					speechHost.SetMLXExecutionHost(d.mlxSpeechHost)
					modelAssetHosts = append(modelAssetHosts, d.mlxSpeechHost)
				}
			}
			speechHost.SetSherpaDiarization(filepath.Join(filepath.Dir(d.cfg.LocalStatePath), "engine-work"), nil)
			aiSvc.SetLocalSpeechExecutionHost(speechHost)
			if speechHost != nil {
				modelAssetHosts = append(modelAssetHosts, speechHost)
			}
			svc.SetModelAssetHostRetirers(modelAssetHosts...)
		}
		engine.ConfigureResidentRelease(ctx, d.logger, modelAssetHosts)
		// The dependency owner materializes exact codec supply through an
		// explicit dependency job; requests only resolve verified supply.
		aiSvc.SetCanonicalAudioPreparation(audiomedia.NewManaged(svc.ResolveMediaCodecDependency), filepath.Join(filepath.Dir(d.cfg.LocalStatePath), "audio-preparation-staging"))
		aiSvc.SetLocalVideoMediaPipeline(videomedia.NewManaged(svc.ResolveMediaCodecDependency))

	}
	if svc != nil {
		llamaVersion := strings.TrimSpace(d.cfg.EngineLlamaVersion)
		if d.cfg.EngineLlamaEnabled || llamaVersion != "" {
			if err := svc.SetLlamaEngineVersion(llamaVersion); err != nil {
				reason := fmt.Sprintf("llama engine version configuration failed (%v)", err)
				d.setDegradedStatus(reason)
				appendStartupFailureAudit(d.auditStore, reason)
				return
			}
		}
		svc.SetEngineManager(engine.NewServiceAdapter(mgr))
	}
}

// ProductStopRequested distinguishes an explicit product exit from failure recovery.
func (d *Daemon) ProductStopRequested() bool { return d != nil && d.productStopRequested.Load() }

// ExternalExecutorService returns the wired RuntimeExternalExecutorService, if available.
func (d *Daemon) ExternalExecutorService() *externalexecservice.Service {
	if d == nil || d.grpc == nil {
		return nil
	}
	return d.grpc.ExternalExecutorService()
}

// ExternalExecutorRegistry returns the wired ExternalExecutor adapter registry, if available.
func (d *Daemon) ExternalExecutorRegistry() *externalexec.Registry {
	if d == nil || d.grpc == nil {
		return nil
	}
	return d.grpc.ExternalExecutorRegistry()
}
