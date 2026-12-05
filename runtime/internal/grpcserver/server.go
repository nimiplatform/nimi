package grpcserver

import (
	"context"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"log/slog"
	"net/url"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aiprofile"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/appregistry"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/comfyui"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/ollama"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	"github.com/nimiplatform/nimi/runtime/internal/idempotency"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/remoteaccess"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/agentsession"
	aiservice "github.com/nimiplatform/nimi/runtime/internal/services/ai"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
	auditservice "github.com/nimiplatform/nimi/runtime/internal/services/audit"
	authservice "github.com/nimiplatform/nimi/runtime/internal/services/auth"
	cognitionservice "github.com/nimiplatform/nimi/runtime/internal/services/cognition"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	connectorservice "github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalagentservice "github.com/nimiplatform/nimi/runtime/internal/services/externalagent"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/services/integration"
	localservice "github.com/nimiplatform/nimi/runtime/internal/services/localservice"
	realmrealtimeservice "github.com/nimiplatform/nimi/runtime/internal/services/realmrealtime"
	runtimeagentservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	runtimeartifactservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	runtimecontrolservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimecontrol"
	"github.com/nimiplatform/nimi/runtime/internal/storedformat"
	"google.golang.org/grpc"
	grpcHealth "google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/keepalive"
)

// Server wraps the gRPC serving stack for the runtime daemon.
type Server struct {
	addr                  string
	state                 *health.State
	logger                *slog.Logger
	grpcServer            *grpc.Server
	protectedServer       *grpc.Server
	localAppServer        *grpc.Server
	healthServer          *grpcHealth.Server
	rpcRegistry           *activeRPCRegistry
	auditStore            *auditlog.Store
	aiObservation         *aitelemetry.Store
	accountService        *accountservice.Service
	authService           *authservice.Service
	aiSvc                 *aiservice.Service
	externalExecRegistry  *externalexec.Registry
	externalExecService   *externalexecservice.Service
	appService            *appservice.Service
	localService          *localservice.Service
	persistenceBackend    *runtimepersistence.Backend
	cognitionV1Owner      *cognitionservice.Service
	agentService          *runtimeagentservice.Service
	agentSessionService   *agentsession.Service
	appActivityService    *appactivity.Service
	integrationService    *integration.Service
	realmRealtimeService  *realmrealtimeservice.Service
	localDevelopmentStore interface{ Close() error }
	localAppKernel        *localappkernel.Kernel
	appInstallCoordinator *nimiappinstall.Coordinator
	remoteAccessService   *remoteaccess.Service
}

const (
	maxGRPCRecvMessageBytes              = 8 << 20
	maxProtectedLocalAppRecvMessageBytes = runtimeartifactservice.MaxInlineBytes + (1 << 20)
	maxGRPCSendMessageBytes              = runtimeartifactservice.MaxInlineBytes + (1 << 20)
	maxGRPCConcurrentStreams             = 128
	grpcIOBufferBytes                    = 32 << 10
	protectedGRPCKeepaliveMinTime        = 10 * time.Second

	sourceMaterializationRealmJWKSPath = "/api/auth/jwks/source-materialization"
)

// @nimi-authority: rule.nimi.desktop.shell-runtime.r011
func protectedGRPCKeepalivePolicy() keepalive.EnforcementPolicy {
	return keepalive.EnforcementPolicy{
		MinTime:             protectedGRPCKeepaliveMinTime,
		PermitWithoutStream: true,
	}
}

type sourceMaterializationWiringDisposition uint8

const (
	sourceMaterializationWiringUnconfigured sourceMaterializationWiringDisposition = iota
	sourceMaterializationWiringReady
	sourceMaterializationWiringRejected
)

type sourceMaterializationWiringConfig struct {
	disposition sourceMaterializationWiringDisposition
	issuer      string
	jwksURL     string
}

func resolveSourceMaterializationWiring(authJWTIssuer, accountRealmBaseURL string) (sourceMaterializationWiringConfig, error) {
	if authJWTIssuer == "" && accountRealmBaseURL == "" {
		return sourceMaterializationWiringConfig{disposition: sourceMaterializationWiringUnconfigured}, nil
	}
	if authJWTIssuer == "" || accountRealmBaseURL == "" {
		return sourceMaterializationWiringConfig{disposition: sourceMaterializationWiringRejected}, fmt.Errorf("source materialization requires Realm issuer and Realm base URL together")
	}
	if authJWTIssuer != strings.TrimSpace(authJWTIssuer) || accountRealmBaseURL != strings.TrimSpace(accountRealmBaseURL) {
		return sourceMaterializationWiringConfig{disposition: sourceMaterializationWiringRejected}, fmt.Errorf("source materialization Realm configuration must not contain surrounding whitespace")
	}

	parsed, err := url.Parse(accountRealmBaseURL)
	if err != nil || !parsed.IsAbs() || parsed.Opaque != "" || parsed.Host == "" || parsed.Hostname() == "" {
		return sourceMaterializationWiringConfig{disposition: sourceMaterializationWiringRejected}, fmt.Errorf("source materialization Realm base URL must be absolute with a host")
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" || strings.Contains(accountRealmBaseURL, "#") {
		return sourceMaterializationWiringConfig{disposition: sourceMaterializationWiringRejected}, fmt.Errorf("source materialization Realm base URL must not contain userinfo, query, or fragment")
	}

	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && !(scheme == "http" && isSourceMaterializationLoopbackHost(parsed.Hostname())) {
		return sourceMaterializationWiringConfig{disposition: sourceMaterializationWiringRejected}, fmt.Errorf("source materialization Realm base URL must use HTTPS outside loopback")
	}

	parsed.Scheme = scheme
	parsed.Path = sourceMaterializationRealmJWKSPath
	parsed.RawPath = ""
	parsed.RawQuery = ""
	parsed.ForceQuery = false
	parsed.Fragment = ""
	parsed.RawFragment = ""
	return sourceMaterializationWiringConfig{
		disposition: sourceMaterializationWiringReady,
		issuer:      authJWTIssuer,
		jwksURL:     parsed.String(),
	}, nil
}

func isSourceMaterializationLoopbackHost(host string) bool {
	host = strings.Trim(strings.ToLower(host), "[]")
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// ProtectedServiceBindings are supplied only after the OS-specific service
// principal, state root, and secure store have been verified. No field is
// sourced from argv, environment, renderer IPC, or user-writable config.
type ProtectedServiceBindings struct {
	NativeAssetReveals               appstorage.AssetRevealViews
	PrimarySecrets                   protectedlocal.BinarySecretStore
	ServiceStateRoot                 string
	ProductControlRoot               string
	RuntimeServiceSID                string
	RuntimeServiceUID                uint32
	PerUserRuntime                   bool
	SourceLocalDevelopment           bool
	LocalDevelopmentConsentStorePath string
	PlatformBundledAppsRoot          string
	AccountCustody                   accountservice.Custody
	AccountPartition                 string
	LocalOSUserIdentity              localappkernel.VerifiedLocalOSUserIdentity
	AccountRealmBaseURL              string
	AccountRealmRealtimeURL          string
	AccountAuthorizationURL          string
	AccountTokenURL                  string
	ConnectorSecrets                 connectorservice.SecretStore
	DesktopSessions                  *protectedlocal.DesktopSessionManager
	LocalAppLaunches                 *protectedlocal.LocalAppLaunchRegistry
	LocalDevelopmentVerifier         protectedlocal.LocalDevelopmentProcessVerifier
	ManagedWebCarrierResolver        protectedlocal.ManagedWebCarrierResolver
	DirectLocalAppLaunches           *protectedlocal.DirectLocalAppLaunches
	RuntimeRestartRequester          runtimecontrolservice.LifecycleRequester
	RuntimeStopRequester             runtimecontrolservice.LifecycleRequester
	// PeerRejections is the verified security state whose native listeners
	// report the processes they refuse; the Runtime records them as transport
	// refusals once its audit plane is composed.
	PeerRejections          PeerRejectionSource
	serviceConfigPath       string
	productControlInstallID string
}

// PeerRejectionSource is implemented by the verified platform security states.
type PeerRejectionSource interface {
	SetPeerRejectionObserver(protectedlocal.PeerRejectionObserver)
}

func NewNonProduction(cfg config.Config, state *health.State, logger *slog.Logger, version string) (*Server, error) {
	productControlRoot, err := ResolveCurrentProcessProductControlRoot()
	if err != nil {
		return nil, fmt.Errorf("resolve fixed non-production Product Control root: %w", err)
	}
	return NewNonProductionAtProductControlRoot(cfg, state, logger, version, productControlRoot)
}

// NewNonProductionAtProductControlRoot keeps direct Runtime owner tests
// independent from the interactive user's Product Control data. Production
// startup never calls this constructor.
func NewNonProductionAtProductControlRoot(cfg config.Config, state *health.State, logger *slog.Logger, version string, productControlRoot string) (*Server, error) {
	productControlRoot = filepath.Clean(strings.TrimSpace(productControlRoot))
	if !filepath.IsAbs(productControlRoot) ||
		productControlRoot == filepath.VolumeName(productControlRoot)+string(filepath.Separator) ||
		filepath.Base(productControlRoot) != ".nimi" {
		return nil, fmt.Errorf("non-production Product Control root must be an absolute .nimi directory")
	}
	security := localservice.ProductControlDataRootSecurityBinding{}
	binding, err := localservice.LoadProductControlDataRootBinding(productControlRoot, security)
	if err != nil {
		return nil, fmt.Errorf("load fixed non-production Product Control data-root authority: %w", err)
	}
	applyProductControlDataRootBinding(&cfg, binding)
	bindRuntimeOwnerStateToProductControlRoot(&cfg)
	return newServer(cfg, state, logger, version, nil, productControlRoot, security)
}

// NewProtectedService resolves the active Product Control data paths in cfg so
// the daemon and its services start with the same selected root.
func NewProtectedService(cfg *config.Config, state *health.State, logger *slog.Logger, version string, bindings ProtectedServiceBindings) (*Server, error) {
	stateRoot := filepath.Clean(strings.TrimSpace(bindings.ServiceStateRoot))
	if !filepath.IsAbs(stateRoot) || stateRoot == filepath.VolumeName(stateRoot)+string(filepath.Separator) {
		return nil, fmt.Errorf("protected service state root must be an absolute non-root path")
	}
	productControlRoot := filepath.Clean(strings.TrimSpace(bindings.ProductControlRoot))
	validProductControlRoot := filepath.IsAbs(productControlRoot) &&
		productControlRoot != filepath.VolumeName(productControlRoot)+string(filepath.Separator)
	if bindings.PerUserRuntime {
		validProductControlRoot = validProductControlRoot && productControlRoot == filepath.Join(stateRoot, ".nimi")
	} else {
		validProductControlRoot = validProductControlRoot && filepath.Base(productControlRoot) == ".nimi"
	}
	if !validProductControlRoot {
		return nil, fmt.Errorf("protected Product Control root does not match the active Runtime custody profile")
	}
	sessionScopedLocalApp := bindings.LocalAppLaunches != nil && bindings.LocalDevelopmentVerifier != nil && bindings.DirectLocalAppLaunches == nil
	directLocalApp := bindings.LocalAppLaunches == nil && bindings.LocalDevelopmentVerifier == nil && bindings.DirectLocalAppLaunches != nil
	if bindings.SourceLocalDevelopment && (!bindings.PerUserRuntime || !directLocalApp) {
		return nil, fmt.Errorf("source-development platform Apps require the verified current-user direct Runtime composition")
	}
	if bindings.AccountCustody == nil || strings.TrimSpace(bindings.AccountPartition) == "" || bindings.ConnectorSecrets == nil || bindings.DesktopSessions == nil ||
		(!sessionScopedLocalApp && !directLocalApp) || bindings.RuntimeRestartRequester == nil {
		return nil, fmt.Errorf("protected service custody, verified account partition, Desktop transport, and matching local-app transport authority are required")
	}
	if directLocalApp != bindings.DesktopSessions.Direct() {
		return nil, fmt.Errorf("protected Desktop and local-app transport authorities must use the same direct or session-scoped mode")
	}
	consentStorePath := filepath.Clean(strings.TrimSpace(bindings.LocalDevelopmentConsentStorePath))
	if !filepath.IsAbs(consentStorePath) || filepath.Base(consentStorePath) != "local-development.db" {
		return nil, fmt.Errorf("protected local-development consent store must be an absolute local-development.db path")
	}
	if _, err := bindings.LocalOSUserIdentity.LocalOSUserAnchor(); err != nil {
		return nil, fmt.Errorf("verified local OS-user identity is required: %w", err)
	}
	productControlSecurity, err := protectedProductControlDataRootSecurityBinding(bindings)
	if err != nil {
		return nil, err
	}
	bundledAppsRoot, err := normalizeOptionalProtectedResourcePath("Platform bundled apps root", bindings.PlatformBundledAppsRoot)
	if err != nil {
		return nil, err
	}
	if err := bindings.DesktopSessions.Validate(context.Background()); err != nil {
		return nil, fmt.Errorf("validate protected Desktop session authority: %w", err)
	}
	bindings.ServiceStateRoot = stateRoot
	bindings.ProductControlRoot = productControlRoot
	bindings.LocalDevelopmentConsentStorePath = consentStorePath
	bindings.PlatformBundledAppsRoot = bundledAppsRoot
	cfg.LocalStatePath = filepath.Join(stateRoot, "runtime", "local-state.json")
	cfg.AppBundledArtifactsRoot = bundledAppsRoot
	serviceConfigPath, err := config.ServiceOwnedConfigPath(cfg.LocalStatePath)
	if err != nil {
		return nil, fmt.Errorf("resolve protected Runtime derived config path: %w", err)
	}
	productControlBinding, err := reconcileProtectedProductControlDataRootConfig(productControlRoot, serviceConfigPath, cfg, productControlSecurity)
	if err != nil {
		return nil, err
	}
	bindings.serviceConfigPath = serviceConfigPath
	bindings.productControlInstallID = productControlBinding.InstallID
	if cfg.DataRootRef != "" {
		sourceRealm := ""
		if bindings.SourceLocalDevelopment {
			sourceRealm = filepath.Base(filepath.Dir(productControlRoot))
		}
		stateDirectory, err := config.EnvironmentStateDirectory(cfg.DataRootRef, sourceRealm)
		if err != nil {
			return nil, err
		}
		if err := localservice.PrepareEnvironmentStateDirectory(cfg.DataRootRef, stateDirectory, productControlSecurity); err != nil {
			return nil, err
		}
		cfg.LocalStatePath = filepath.Join(stateDirectory, "local-state.json")
		cfg.ManagedRoots.Accounts = stateDirectory
	}
	// @nimi-authority: rule.nimi.runtime.service-operations.r092
	// Owners classify their stored data read-only before any of them opens,
	// reconciles, converts, or repairs the selected root.
	if refusal := preflightProtectedStoredData(*cfg); refusal != nil {
		maintenance, err := newProtectedMaintenanceServer(logger, *cfg, bindings, productControlRoot, productControlSecurity, serviceConfigPath, refusal)
		if err != nil {
			return nil, fmt.Errorf("serve maintenance for refused stored data: %w (refusal: %v)", err, refusal)
		}
		return nil, &MaintenanceRequiredError{Maintenance: maintenance}
	}
	server, err := newServer(*cfg, state, logger, version, &bindings, productControlRoot, productControlSecurity)
	if refusal, ok := storedformat.As(err); ok {
		maintenance, maintenanceErr := newProtectedMaintenanceServer(logger, *cfg, bindings, productControlRoot, productControlSecurity, serviceConfigPath, refusal)
		if maintenanceErr != nil {
			return nil, fmt.Errorf("serve maintenance for refused recovery snapshot: %w", maintenanceErr)
		}
		return nil, &MaintenanceRequiredError{Maintenance: maintenance}
	}
	return server, err
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-007e
func bindRuntimeOwnerStateToProductControlRoot(cfg *config.Config) {
	if cfg == nil {
		return
	}
	root := strings.TrimSpace(cfg.DataRootRef)
	if root == "" {
		return
	}
	cfg.LocalStatePath = filepath.Join(root, "core", "local-state.json")
}

func protectedProductControlDataRootSecurityBinding(bindings ProtectedServiceBindings) (localservice.ProductControlDataRootSecurityBinding, error) {
	if goruntime.GOOS != "windows" && goruntime.GOOS != "darwin" {
		return localservice.ProductControlDataRootSecurityBinding{}, nil
	}
	if goruntime.GOOS == "darwin" {
		interactiveUserUID, _, ok := bindings.LocalOSUserIdentity.MacOSInteractiveUser()
		if !ok || interactiveUserUID == 0 {
			return localservice.ProductControlDataRootSecurityBinding{}, fmt.Errorf("protected macOS Product Control requires the verified interactive-user UID")
		}
		runtimeServiceUID := bindings.RuntimeServiceUID
		if bindings.PerUserRuntime {
			if runtimeServiceUID != interactiveUserUID {
				return localservice.ProductControlDataRootSecurityBinding{}, fmt.Errorf("per-user macOS Product Control requires one current-user Runtime UID")
			}
			return localservice.ProductControlDataRootSecurityBinding{
				InteractiveUserUID: interactiveUserUID,
				RuntimeServiceUID:  runtimeServiceUID,
				PerUserRuntime:     true,
			}, nil
		}
		if runtimeServiceUID == 0 || runtimeServiceUID == interactiveUserUID {
			return localservice.ProductControlDataRootSecurityBinding{}, fmt.Errorf("protected macOS Product Control requires the distinct fixed Runtime service UID")
		}
		return localservice.ProductControlDataRootSecurityBinding{
			InteractiveUserUID: interactiveUserUID,
			RuntimeServiceUID:  runtimeServiceUID,
		}, nil
	}
	interactiveUserSID, ok := bindings.LocalOSUserIdentity.WindowsInteractiveUserSID()
	if !ok || strings.TrimSpace(interactiveUserSID) == "" {
		return localservice.ProductControlDataRootSecurityBinding{}, fmt.Errorf("protected Windows Product Control requires the verified interactive-user SID")
	}
	runtimeServiceSID := strings.TrimSpace(bindings.RuntimeServiceSID)
	if bindings.PerUserRuntime {
		if runtimeServiceSID != "" {
			return localservice.ProductControlDataRootSecurityBinding{}, fmt.Errorf("per-user Windows Product Control cannot carry a distinct Runtime service SID")
		}
		return localservice.ProductControlDataRootSecurityBinding{
			InteractiveUserSID:   interactiveUserSID,
			RuntimeServiceSID:    interactiveUserSID,
			ProductionServiceSID: protectedlocal.WindowsProductionServiceSID,
			PerUserRuntime:       true,
		}, nil
	}
	if !strings.HasPrefix(runtimeServiceSID, "S-1-5-80-") {
		return localservice.ProductControlDataRootSecurityBinding{}, fmt.Errorf("protected Windows Product Control requires the verified Runtime service SID")
	}
	return localservice.ProductControlDataRootSecurityBinding{
		InteractiveUserSID:   interactiveUserSID,
		RuntimeServiceSID:    runtimeServiceSID,
		ProductionServiceSID: protectedlocal.WindowsProductionServiceSID,
	}, nil
}

func normalizeOptionalProtectedResourcePath(label string, value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", nil
	}
	cleaned := filepath.Clean(trimmed)
	if !filepath.IsAbs(cleaned) || cleaned == filepath.VolumeName(cleaned)+string(filepath.Separator) {
		return "", fmt.Errorf("%s must be an absolute non-root path", label)
	}
	return cleaned, nil
}

// @nimi-authority: definition.nimi.platform.product-lifecycle.product-control-record
func reconcileProtectedProductControlDataRootConfig(productControlRoot string, serviceConfigPath string, cfg *config.Config, security localservice.ProductControlDataRootSecurityBinding) (localservice.ProductControlDataRootBinding, error) {
	if cfg == nil {
		return localservice.ProductControlDataRootBinding{}, fmt.Errorf("protected Runtime config is required")
	}
	binding, err := localservice.LoadProductControlDataRootBinding(productControlRoot, security)
	if err != nil {
		return localservice.ProductControlDataRootBinding{}, fmt.Errorf("load fixed Product Control data-root authority: %w", err)
	}
	// Product Control is canonical and the service config is derived. This
	// write is intentionally idempotent: besides first materialization it
	// closes the crash window where root activation committed but the process
	// exited before the derived config write replaced the former root.
	if binding.DataRoot != "" {
		if _, err := config.WriteServiceOwnedDataRoot(serviceConfigPath, binding.DataRoot); err != nil {
			return localservice.ProductControlDataRootBinding{}, fmt.Errorf("reconcile protected Runtime data-root proof from Product Control: %w", err)
		}
	} else {
		// A system service can next bind a different verified OS user whose
		// Product Control has not selected a root. The former user's derived
		// selection is not authority for that first-run session.
		if err := config.ClearServiceOwnedDataRoot(serviceConfigPath); err != nil {
			return localservice.ProductControlDataRootBinding{}, fmt.Errorf("clear protected Runtime data-root proof for unselected Product Control: %w", err)
		}
	}
	if err := config.ApplyServiceOwnedDataRoot(cfg, serviceConfigPath); err != nil {
		return localservice.ProductControlDataRootBinding{}, fmt.Errorf("apply protected Runtime data-root proof from Product Control: %w", err)
	}
	if err := validateProtectedProductControlDataRootBinding(binding, *cfg); err != nil {
		return localservice.ProductControlDataRootBinding{}, err
	}
	return binding, nil
}

func validateProtectedProductControlDataRootBinding(binding localservice.ProductControlDataRootBinding, cfg config.Config) error {
	configuredRoot := strings.TrimSpace(cfg.DataRootRef)
	if binding.DataRoot == "" {
		for label, value := range map[string]string{
			"dataRootRef":               configuredRoot,
			"localModelsPath":           cfg.LocalModelsPath,
			"managedRoots.models":       cfg.ManagedRoots.Models,
			"managedRoots.dependencies": cfg.ManagedRoots.Dependencies,
			"managedRoots.environments": cfg.ManagedRoots.Environments,
			"managedRoots.apps":         cfg.ManagedRoots.Apps,
			"managedRoots.accounts":     cfg.ManagedRoots.Accounts,
			"managedRoots.logs":         cfg.ManagedRoots.Logs,
			"managedRoots.audit":        cfg.ManagedRoots.Audit,
		} {
			if strings.TrimSpace(value) != "" {
				return fmt.Errorf("protected Runtime derived config %s exists without a Product Control dataRoot.path", label)
			}
		}
		return nil
	}
	if configuredRoot == "" || !sameProductControlPath(configuredRoot, binding.DataRoot) {
		return fmt.Errorf("protected Runtime derived dataRootRef does not match Product Control dataRoot.path")
	}
	expected := map[string]string{
		"localModelsPath":           filepath.Join(binding.DataRoot, "models"),
		"managedRoots.models":       filepath.Join(binding.DataRoot, "models"),
		"managedRoots.dependencies": filepath.Join(binding.DataRoot, "dependencies"),
		"managedRoots.environments": filepath.Join(binding.DataRoot, "environments"),
		"managedRoots.apps":         filepath.Join(binding.DataRoot, "apps"),
		"managedRoots.accounts":     filepath.Join(binding.DataRoot, "accounts"),
		"managedRoots.logs":         filepath.Join(binding.DataRoot, "logs"),
		"managedRoots.audit":        filepath.Join(binding.DataRoot, "audit"),
	}
	actual := map[string]string{
		"localModelsPath":           cfg.LocalModelsPath,
		"managedRoots.models":       cfg.ManagedRoots.Models,
		"managedRoots.dependencies": cfg.ManagedRoots.Dependencies,
		"managedRoots.environments": cfg.ManagedRoots.Environments,
		"managedRoots.apps":         cfg.ManagedRoots.Apps,
		"managedRoots.accounts":     cfg.ManagedRoots.Accounts,
		"managedRoots.logs":         cfg.ManagedRoots.Logs,
		"managedRoots.audit":        cfg.ManagedRoots.Audit,
	}
	for label, want := range expected {
		if !sameProductControlPath(actual[label], want) {
			return fmt.Errorf("protected Runtime derived config %s does not match Product Control dataRoot.path", label)
		}
	}
	return nil
}

func applyProductControlDataRootBinding(cfg *config.Config, binding localservice.ProductControlDataRootBinding) {
	if cfg == nil {
		return
	}
	root := strings.TrimSpace(binding.DataRoot)
	if root == "" {
		cfg.DataRootRef = ""
		cfg.LocalModelsPath = ""
		cfg.ManagedRoots = config.ManagedRootsConfig{}
		return
	}
	cfg.DataRootRef = root
	cfg.LocalModelsPath = filepath.Join(root, "models")
	cfg.ManagedRoots = config.ManagedRootsConfig{
		Models:       filepath.Join(root, "models"),
		Dependencies: filepath.Join(root, "dependencies"),
		Environments: filepath.Join(root, "environments"),
		Apps:         filepath.Join(root, "apps"),
		Accounts:     filepath.Join(root, "accounts"),
		Logs:         filepath.Join(root, "logs"),
		Audit:        filepath.Join(root, "audit"),
	}
}

func sameProductControlPath(left string, right string) bool {
	left = filepath.Clean(strings.TrimSpace(left))
	right = filepath.Clean(strings.TrimSpace(right))
	if goruntime.GOOS == "windows" {
		return strings.EqualFold(left, right)
	}
	return left == right
}

// @nimi-authority: rule.nimi.cognition.runtime-bridge.r010
// composeCognitionV1Owner keeps Cognition construction inside its optional
// capability failure domain. Cognition Memory and snapshot-bound Agent Source
// are exposed only through RuntimeAgent mediation; the retired generic
// Cognition RPC is never registered.
func composeCognitionV1Owner(logger *slog.Logger, cfg config.Config) *cognitionservice.Service {
	cognitionSvc, err := cognitionservice.NewV1Owner(logger, cfg)
	if err == nil {
		return cognitionSvc
	}
	logger.Error(
		"runtime cognition capability unavailable after initialization failure",
		"capability", "cognition.v1_owner",
		"reason_code", runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE.String(),
		"error", err,
	)
	return nil
}

func newServer(cfg config.Config, state *health.State, logger *slog.Logger, version string, protected *ProtectedServiceBindings, productControlRoot string, productControlSecurity localservice.ProductControlDataRootSecurityBinding) (*Server, error) {
	addr := cfg.GRPCAddr
	idempotencyStore, err := idempotency.New(24*time.Hour, cfg.IdempotencyCapacity)
	if err != nil {
		return nil, fmt.Errorf("configure idempotency store: %w", err)
	}
	// The audit plane persists in the Runtime backend, so the backend opens
	// before any owner that records audit is constructed.
	backend, err := runtimepersistence.Open(logger, cfg.LocalStatePath, runtimeagentservice.ValidateConversationStorage)
	if err != nil {
		return nil, fmt.Errorf("init Runtime persistence: %w", err)
	}
	keepBackend := false
	defer func() {
		if !keepBackend {
			_ = backend.Close()
		}
	}()
	auditStore, err := auditlog.Open(backend, logger, cfg.AuditRingBufferSize, cfg.UsageStatsBufferSize)
	if err != nil {
		return nil, fmt.Errorf("init Runtime audit store: %w", err)
	}
	aiObservation := aitelemetry.Open(backend, logger)
	keepAIObservation := false
	defer func() {
		if !keepAIObservation {
			_ = aiObservation.Close()
		}
	}()
	desktopRefusals := newTransportRefusalAudit(auditStore, transportDesktop)
	localAppRefusals := newTransportRefusalAudit(auditStore, transportLocalApp)
	appRegistry := appregistry.New()
	var localDevelopmentStore *appservice.LocalDevelopmentStore
	var localAppKernel *localappkernel.Kernel
	var appInstallCoordinator *nimiappinstall.Coordinator
	if protected != nil {
		var developmentStore *appservice.LocalDevelopmentStore
		var developmentErr error
		if protected.DirectLocalAppLaunches != nil {
			developmentStore, developmentErr = appservice.OpenDirectLocalDevelopmentStore(protected.LocalDevelopmentConsentStorePath)
		} else {
			developmentStore, developmentErr = appservice.OpenLocalDevelopmentStore(
				protected.LocalDevelopmentConsentStorePath,
				protected.DesktopSessions.BootEpoch(),
			)
		}
		if developmentErr != nil {
			return nil, fmt.Errorf("open local-development store: %w", developmentErr)
		}
		if protected.PerUserRuntime {
			if _, enableErr := developmentStore.SetDeveloperMode(context.Background(), true); enableErr != nil {
				_ = developmentStore.Close()
				return nil, fmt.Errorf("enable source D2 local development: %w", enableErr)
			}
		}
		localDevelopmentStore = developmentStore
		if strings.TrimSpace(cfg.DataRootRef) != "" {
			options := localappkernel.Options{HostInstallID: protected.productControlInstallID, DataRoot: cfg.DataRootRef}
			kernel, kernelErr := localappkernel.OpenEnvironmentSQLite(
				context.Background(), filepath.Dir(cfg.LocalStatePath), protected.LocalOSUserIdentity, options,
			)
			if kernelErr != nil {
				return nil, fmt.Errorf("open local-app kernel: %w", kernelErr)
			}
			localAppKernel = kernel
		}
	}
	keepLocalDevelopmentStore := false
	defer func() {
		if !keepLocalDevelopmentStore && appInstallCoordinator != nil {
			_ = appInstallCoordinator.Close()
		}
		if !keepLocalDevelopmentStore && localDevelopmentStore != nil {
			_ = localDevelopmentStore.Close()
		}
		if !keepLocalDevelopmentStore && localAppKernel != nil {
			_ = localAppKernel.Close()
		}
	}()
	rpcRegistry := newActiveRPCRegistry(nil)

	h := grpcHealth.NewServer()
	capabilityAuthorizer := protectedCapabilityAuthorizer(protectedCarrierOnlyCapabilityAuthorizer{})
	authOptions := make([]authservice.Option, 0, 1)
	if protected != nil {
		authOptions = append(authOptions, authservice.WithDesktopSessionManager(protected.DesktopSessions))
	}
	authSvc := authservice.NewWithDependencies(
		logger, auditStore,
		int32(cfg.SessionTTLMinSeconds), int32(cfg.SessionTTLMaxSeconds),
		authOptions...,
	)
	var protectedGRPCServer *grpc.Server
	var localAppGRPCServer *grpc.Server
	var accountSvc *accountservice.Service
	if protected != nil {
		primaryKeyScope := ""
		if protected.PrimarySecrets != nil && protected.productControlInstallID != "" {
			anchor, anchorErr := protected.LocalOSUserIdentity.LocalOSUserAnchor()
			if anchorErr != nil {
				return nil, fmt.Errorf("resolve stable primary Runtime identity scope: %w", anchorErr)
			}
			primaryKeyScope = protected.productControlInstallID + "\x00" + anchor
		}
		accountSvc = accountservice.NewProduction(logger, accountservice.ProductionConfig{
			RealmBaseURL:     protected.AccountRealmBaseURL,
			RealmRealtimeURL: protected.AccountRealmRealtimeURL,
			AuthorizationURL: protected.AccountAuthorizationURL,
			TokenURL:         protected.AccountTokenURL,
			CustodyPartition: protected.AccountPartition,
			Custody:          protected.AccountCustody,
			PrimarySecrets:   protected.PrimarySecrets,
			PrimaryKeyScope:  primaryKeyScope,
			AppRegistry:      appRegistry,
			AuditStore:       auditStore,
		})
	} else {
		accountSvc = accountservice.New(logger)
	}
	authSvc.SetRuntimeAccountSecurityContextProvider(accountSvc)
	realmRealtimeSvc := realmrealtimeservice.New(logger, accountSvc)
	runtimeControlSvc := runtimecontrolservice.New(nil, nil, nil)
	if protected != nil {
		runtimeControlSvc = runtimecontrolservice.New(protected.DesktopSessions, protected.RuntimeRestartRequester, protected.RuntimeStopRequester)
	}

	// AuthN validator — JWKS mode (K-AUTHN-004). revocationUrl shares the
	// bearer JWT restart config group with issuer/audience/jwksUrl, so the full
	// group must validate together or the chain fails closed (K-AUTHN-006).
	authnValidator, authnErr := authn.NewValidator(cfg.AuthJWTJWKSURL, cfg.AuthJWTIssuer, cfg.AuthJWTAudience)
	if authnErr == nil {
		authnErr = authn.ValidateConfigGroup(cfg.AuthJWTJWKSURL, cfg.AuthJWTIssuer, cfg.AuthJWTAudience, cfg.AuthJWTRevocationURL)
	}
	if authnErr != nil {
		logger.Warn("JWT authn validator init failed; all JWT tokens will be rejected", "error", authnErr)
		authnValidator, _ = authn.NewValidator("", "", "")
	} else {
		authnValidator.SetRevocationURL(cfg.AuthJWTRevocationURL)
	}

	g := grpc.NewServer(
		grpc.MaxRecvMsgSize(maxGRPCRecvMessageBytes),
		grpc.MaxSendMsgSize(maxGRPCSendMessageBytes),
		grpc.MaxConcurrentStreams(maxGRPCConcurrentStreams),
		grpc.ReadBufferSize(grpcIOBufferBytes),
		grpc.WriteBufferSize(grpcIOBufferBytes),
		grpc.ChainUnaryInterceptor(
			newUnaryVersionInterceptor(logger, version),
			newUnaryLifecycleInterceptor(state),
			newUnaryPublicTransportInterceptor(),
			newUnaryActivityInterceptor(rpcRegistry),
			newUnaryProtocolInterceptor(idempotencyStore),
			authn.NewUnaryInterceptor(authnValidator),
			newUnaryAuthzInterceptor(capabilityAuthorizer),
			newUnaryAuditInterceptor(auditStore),
		),
		grpc.ChainStreamInterceptor(
			newStreamVersionInterceptor(logger, version),
			newStreamLifecycleInterceptor(state),
			newStreamPublicTransportInterceptor(),
			newStreamActivityInterceptor(rpcRegistry),
			newStreamProtocolInterceptor(),
			authn.NewStreamInterceptor(authnValidator),
			newStreamAuthzInterceptor(capabilityAuthorizer),
			newStreamAuditInterceptor(auditStore),
		),
	)
	healthpb.RegisterHealthServer(g, h)
	auditSvc := auditservice.New(state, logger, auditStore)
	auditSvc.SetAIObservationStore(aiObservation)
	runtimev1.RegisterRuntimeAuditServiceServer(g, auditSvc)

	connectorBasePath := filepath.Join(filepath.Dir(cfg.LocalStatePath), "connectors")
	connStore := connectorservice.NewConnectorStore(connectorBasePath)
	if protected != nil {
		connectorBasePath = filepath.Join(protected.ServiceStateRoot, "connectors")
		connStore = connectorservice.NewConnectorStoreWithSecretStore(connectorBasePath, protected.ConnectorSecrets,
			connectorservice.WithChatGPTPlanRenewer(connectorservice.NewChatGPTPlanHTTPRenewer(nil)))
	}
	if err := connStore.ReconcileStartup(); err != nil {
		return nil, fmt.Errorf("reconcile connector store: %w", err)
	}
	// @nimi-authority: rule.nimi.runtime.security-core.r012
	// ExternalExecutor metadata and optional credential custody stay strictly under
	// the current Runtime's private protected state partition, never DataRootRef.
	externalExecStateRoot := filepath.Dir(cfg.LocalStatePath)
	var externalExecSecrets connectorservice.SecretStore
	if protected != nil {
		externalExecStateRoot = protected.ServiceStateRoot
		externalExecSecrets = protected.ConnectorSecrets
	}
	externalExecStore := externalexecservice.NewStore(externalExecStateRoot, externalExecSecrets)
	if err := externalExecStore.ReconcileStartup(); err != nil {
		return nil, fmt.Errorf("reconcile external executor store: %w", err)
	}
	externalExecRegistry, err := NewDefaultExternalExecutorRegistry()
	if err != nil {
		return nil, fmt.Errorf("register built-in external executors: %w", err)
	}
	externalExecSvc := externalexecservice.New(logger, externalExecStore, externalExecRegistry, auditStore)
	artifactStore, err := runtimeartifactservice.NewDiskStoreForLocalStatePath(cfg.LocalStatePath)
	if err != nil {
		return nil, fmt.Errorf("init runtime artifact store: %w", err)
	}
	if err := artifactStore.ReconcileAbandonedWrites(); err != nil {
		return nil, fmt.Errorf("reconcile interrupted artifact writes: %w", err)
	}
	var aiSvc *aiservice.Service
	jobWorkAuthorizer := appservice.NewJobWorkAuthorizer(accountSvc, localAppKernel)
	if protected != nil {
		aiSvc, err = aiservice.NewProtected(logger, auditStore, connStore, cfg, aiservice.WithJobWorkAuthorizer(jobWorkAuthorizer))
	} else {
		aiSvc, err = aiservice.New(logger, auditStore, connStore, cfg, aiservice.WithJobWorkAuthorizer(jobWorkAuthorizer))
	}
	if err != nil {
		return nil, fmt.Errorf("init ai service: %w", err)
	}
	aiSvc.SetRuntimeArtifactStore(artifactStore)
	aiSvc.SetAIObservationStore(aiObservation)
	aiSvc.SetExternalExecutorRegistry(externalExecRegistry)
	aiSvc.SetExternalExecutorService(externalExecSvc)
	if err := aiSvc.ReconcileNativeBodyPublications(); err != nil {
		return nil, fmt.Errorf("recover native Job body publication: %w", err)
	}
	// AIConfig options and effective selections project the same current-account
	// model availability that admits ChatGPT-plan dispatch.
	connStore.SetAccountModelAvailability(connectorservice.NewChatGPTPlanAccountAvailability(connStore, aiSvc.CloudProvider()))
	runtimev1.RegisterRuntimeAiServiceServer(g, aiSvc)
	runtimev1.RegisterRuntimeAiRealtimeServiceServer(g, aiSvc)
	runtimev1.RegisterRuntimeAiVideoSessionServiceServer(g, aiSvc)

	localSvc, err := localservice.NewRuntimeWithProductControlDataRoot(logger, auditStore, cfg.LocalStatePath, cfg.LocalAuditCapacity, cfg.LocalModelsPath, cfg.DataRootRef)
	if err != nil {
		return nil, fmt.Errorf("init local service: %w", err)
	}
	keepLocalService := false
	defer func() {
		if !keepLocalService {
			localSvc.Close()
		}
	}()
	if err := localSvc.SetProductVersion(version); err != nil {
		return nil, fmt.Errorf("init local service product version: %w", err)
	}
	if err := localSvc.SetProductControlRoot(productControlRoot); err != nil {
		return nil, fmt.Errorf("bind fixed Product Control root: %w", err)
	}
	if err := localSvc.SetProductControlDataRootSecurityBinding(productControlSecurity); err != nil {
		return nil, fmt.Errorf("bind Product Control data-root security identities: %w", err)
	}
	if protected != nil {
		// Same verified OS-user anchor the local-app kernel uses for launch
		// profiles; without it the selected-root scope projection stays null.
		if anchor, anchorErr := protected.LocalOSUserIdentity.LocalOSUserAnchor(); anchorErr == nil {
			if err := localSvc.SetProductControlHostProfileAnchor(anchor); err != nil {
				return nil, fmt.Errorf("bind Host technical profile OS-user anchor: %w", err)
			}
		} else {
			logger.Warn("Host technical profile scope unavailable: verified OS-user anchor missing", "error", anchorErr)
		}
	}
	if protected != nil {
		serviceConfigPath := strings.TrimSpace(protected.serviceConfigPath)
		if serviceConfigPath == "" {
			return nil, fmt.Errorf("resolve service-owned Runtime config path: protected path is unavailable")
		}
		localSvc.SetProductControlDataRootConfigWriter(func(dataRootRef string) (bool, error) {
			return config.WriteServiceOwnedDataRoot(serviceConfigPath, dataRootRef)
		})
		localSvc.SetProductControlDataRootConfigValidator(func(dataRootRef string) error {
			return config.ValidateServiceOwnedDataRootMutation(serviceConfigPath, dataRootRef)
		})
	} else {
		initialDataRoot := cfg.DataRootRef
		localSvc.SetProductControlDataRootConfigWriter(func(dataRootRef string) (bool, error) {
			return !sameProductControlPath(initialDataRoot, dataRootRef), nil
		})
		localSvc.SetProductControlDataRootConfigValidator(func(string) error { return nil })
	}
	localSvc.SetRuntimeAccountProjectionProvider(accountSvc)
	runtimev1.RegisterRuntimeLocalServiceServer(g, localSvc)
	aiConfigStore, err := aiconfig.NewSQLiteStore(backend)
	if err != nil {
		return nil, fmt.Errorf("init AIConfig store: %w", err)
	}
	aiProfileStore, err := aiprofile.NewSQLiteStore(backend)
	if err != nil {
		return nil, fmt.Errorf("init AIProfile store: %w", err)
	}
	aiSvc.SetAIConfigStore(aiConfigStore)
	if err := migrateLegacyRemoteModelCatalogIDs(context.Background(), logger, connStore, aiSvc.SpeechCatalogResolver(), aiConfigStore, aiSvc); err != nil {
		return nil, fmt.Errorf("migrate legacy remoteModelCatalogId state: %w", err)
	}
	agentSvc, err := runtimeagentservice.NewWithBackend(logger, cfg.LocalStatePath, backend)
	if err != nil {
		return nil, fmt.Errorf("init agent core service: %w", err)
	}
	agentSvc.SetAIConfigStore(aiConfigStore)
	agentSvc.SetAIProfileStore(aiProfileStore)
	agentSvc.SetConnectorStore(connStore)
	agentSvc.SetExternalExecutorService(externalExecSvc)
	agentSvc.SetModelCatalog(aiSvc.SpeechCatalogResolver())
	if cfg.RuntimeID == "" {
		logger.Warn("source materialization disabled; Runtime identity is not configured")
	} else if err := agentSvc.SetSourceMaterializationRuntimeIdentity(cfg.RuntimeID); err != nil {
		logger.Warn("source materialization disabled; Runtime identity binding failed", "error", err)
	}
	materializationWiring, materializationWiringErr := resolveSourceMaterializationWiring(cfg.AuthJWTIssuer, cfg.AccountRealmBaseURL)
	if materializationWiringErr != nil {
		logger.Warn("source materialization disabled; Realm admission configuration is invalid", "error", materializationWiringErr)
	} else if materializationWiring.disposition == sourceMaterializationWiringUnconfigured {
		logger.Warn("source materialization disabled; Realm acquisition is not configured")
	} else {
		materializationIssuer, err := newAccountRealmSourceMaterializationIssuer(accountSvc, materializationWiring.issuer)
		if err != nil {
			logger.Warn("source materialization disabled; Realm acquisition initialization failed", "error", err)
		} else {
			agentSvc.SetRealmSourceMaterializationIssuer(materializationIssuer)
		}
	}
	agentSvc.SetRuntimeAccountProjectionProvider(accountSvc)
	agentSvc.SetRealmCharacterPublicAvatarResolver(accountSvc)
	agentSvc.SetRealmCharacterDiscoveryReader(accountSvc)
	agentSvc.SetRealmCharacterPublicIntroductionResolver(accountSvc)
	accountSvc.SetLocalAgentOwnershipResolver(agentSvc)
	agentSvc.SetAuditStore(auditStore)
	agentSvc.SetRuntimeArtifactStore(artifactStore)
	agentSvc.SetRuntimePrivateAIBridge(runtimeagentservice.NewAIBackedRuntimePrivateAIBridge(aiSvc))
	agentSvc.SetVoiceAssetResolver(runtimeagentservice.NewAIBackedVoiceAssetResolver(aiSvc))
	agentSvc.SetVoiceLipsyncScenarioExecutor(aiSvc, "", runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED)
	agentSvc.SetSharedLocalAgentPresetVoiceResolver(aiSvc)
	agentSvc.SetAgentVoiceTranscriptionScenarioExecutor(aiSvc)
	agentSvc.SetAgentRealtimeAIExecutor(aiSvc)
	aiSvc.SetRuntimeAccountProjectionProvider(accountSvc)
	runtimev1.RegisterRuntimeAgentServiceServer(g, agentSvc)

	// K-SCHED-004: register target-agnostic denial checks. Device profile is
	// collected on each Peek (no caching per K-SCHED-004).

	// Denial 1: disk below safety threshold (K-CFG driven, K-SCHED-004).
	diskDenialThreshold := cfg.SchedulingDiskDenialThresholdBytes
	if diskDenialThreshold <= 0 {
		diskDenialThreshold = 500 * 1024 * 1024 // fallback 500 MB
	}
	aiSvc.RegisterSchedulerDenialCheck(func() (bool, string) {
		resp, err := localSvc.CollectDeviceProfile(context.Background(), &runtimev1.CollectDeviceProfileRequest{})
		if err != nil || resp == nil || resp.GetProfile() == nil {
			return false, ""
		}
		free := resp.GetProfile().GetDiskFreeBytes()
		if free > 0 && free < diskDenialThreshold {
			return true, fmt.Sprintf("disk free space %d bytes is below safety threshold %d bytes", free, diskDenialThreshold)
		}
		return false, ""
	})

	// K-SCHED-005: resource assessor for risk states.
	// Collects device profile on each Peek call (no caching per K-DEV-008).
	aiSvc.SetSchedulerResourceAssessor(func() *scheduler.ResourceSnapshot {
		resp, err := localSvc.CollectDeviceProfile(context.Background(), &runtimev1.CollectDeviceProfileRequest{})
		if err != nil || resp == nil || resp.GetProfile() == nil {
			return nil
		}
		p := resp.GetProfile()
		gpu := p.GetGpu()
		memoryModel := "unknown"
		if gpu != nil {
			switch gpu.GetMemoryModel() {
			case runtimev1.GpuMemoryModel_GPU_MEMORY_MODEL_DISCRETE:
				memoryModel = "discrete"
			case runtimev1.GpuMemoryModel_GPU_MEMORY_MODEL_UNIFIED:
				memoryModel = "unified"
			}
		}
		return &scheduler.ResourceSnapshot{
			TotalRAMBytes:      p.GetTotalRamBytes(),
			AvailableRAMBytes:  p.GetAvailableRamBytes(),
			TotalVRAMBytes:     gpu.GetTotalVramBytes(),
			AvailableVRAMBytes: gpu.GetAvailableVramBytes(),
			DiskFreeBytes:      p.GetDiskFreeBytes(),
			GPUAvailable:       gpu.GetAvailable(),
			MemoryModel:        memoryModel,
		}
	})

	// K-SCHED-005: risk thresholds from config.
	preemptionPct := cfg.SchedulingPreemptionOccupancyPercent
	if preemptionPct <= 0 || preemptionPct > 100 {
		preemptionPct = 75
	}
	aiSvc.SetSchedulerRiskThresholds(scheduler.RiskThresholds{
		SlowdownRAMBytes:         cfg.SchedulingSlowdownRAMThresholdBytes,
		SlowdownVRAMBytes:        cfg.SchedulingSlowdownVRAMThresholdBytes,
		SlowdownDiskBytes:        cfg.SchedulingSlowdownDiskThresholdBytes,
		PreemptionOccupancyRatio: float64(preemptionPct) / 100.0,
	})

	connSvc := connectorservice.New(logger, connStore, auditStore)
	connSvc.SetCloudProvider(aiSvc.CloudProvider())
	connSvc.SetModelCatalogResolver(aiSvc.SpeechCatalogResolver())
	runtimev1.RegisterRuntimeConnectorServiceServer(g, connSvc)
	runtimev1.RegisterRuntimeExternalExecutorServiceServer(g, externalExecSvc)
	logger.Info("runtime in-process mode enabled")

	cognitionSvc := composeCognitionV1Owner(logger, cfg)
	var (
		memoryStore       *cognitionmemory.Store
		memoryBridge      *cognitionmemory.Bridge
		memoryFacade      *cognitionmemory.Facade
		memoryTermination *cognitionmemory.TerminationService
	)
	if cognitionSvc != nil {
		cognitionSvc.SetAgentSourceEmbeddingExecutor(newAgentSourceEmbeddingExecutor(agentSvc, aiSvc))
		memoryStore = cognitionmemory.NewStore(backend)
		memoryStore.SetEmbeddingDisposer(cognitionMemoryPayloadDisposer(aiSvc))
		memoryStore.SetAgentEmbeddingDisposer(aiSvc.DisposeAgentMemoryEmbeddingPayloads)
		memoryCapabilities := newCognitionMemoryCapabilityProvider(backend, agentSvc, aiSvc, memoryStore)
		memoryOwner := cognitionmemory.NewOwnerAdapter(
			cognitionSvc.MemoryCore(),
			memoryStore.BindingForOwner,
			func(ctx context.Context, binding cognitionmemory.Binding) (memoryv1.CapabilitySnapshot, error) {
				snapshot, _, err := memoryCapabilities(ctx, binding)
				return snapshot, err
			},
		)
		memoryBridge = cognitionmemory.NewBridge(memoryStore, memoryOwner, agentSvc.AuthorizeCognitionMemoryBinding)
		memoryFacade = cognitionmemory.NewFacade(
			memoryStore,
			memoryOwner,
			memoryBridge,
			agentSvc.AuthorizeCognitionMemoryBinding,
			memoryCapabilities,
		)
		memoryTermination = cognitionmemory.NewTerminationService(memoryStore, memoryOwner)
		rootActivationID, active, activationErr := localSvc.CurrentProductControlRootActivationID()
		if activationErr != nil {
			return nil, fmt.Errorf("resolve Cognition Memory root activation: %w", activationErr)
		}
		if active {
			changed, fenceErr := memoryStore.FenceRootActivationJobs(context.Background(), rootActivationID)
			if fenceErr != nil {
				return nil, fmt.Errorf("fence Cognition Memory root activation jobs: %w", fenceErr)
			}
			if changed {
				logger.Info("Cognition Memory non-portable jobs fenced for data-root activation")
			}
		}
	}
	var agentSessionSvc *agentsession.Service
	if protected != nil {
		// Open sessions.db (running migrateNamedHandoffIsolation) and fence any
		// pre-migration content-bearing Cognition Memory outbox rows/receipts for
		// restricted named handoffs BEFORE ConfigureCognitionMemory starts draining.
		var sessionErr error
		agentSessionSvc, sessionErr = openProductionAgentSessionService(cfg, logger, aiSvc, agentSvc, memoryFacade, localAppKernel)
		if sessionErr != nil {
			return nil, fmt.Errorf("initialize AgentSession owner: %w", sessionErr)
		}
	}
	if cognitionSvc != nil {
		if err := agentSvc.ConfigureCognitionMemory(memoryStore, memoryBridge, memoryFacade, memoryTermination); err != nil {
			return nil, fmt.Errorf("configure Cognition Memory owner path: %w", err)
		}
	}
	if agentSessionSvc != nil {
		startProductionAgentSessionBackgroundWork(agentSessionSvc)
	}
	agentSvc.SetSourceCognitionBridge(cognitionSvc)
	// Observe terminal Account deletion only after the complete local fence and
	// Cognition owner composition is installed. An early refresh must never hand
	// a terminal fact to a partially configured observer.
	accountSvc.SetRealmAccountDeletedObserver(agentSvc)

	externalAgentSvc := externalagentservice.New(logger)
	runtimev1.RegisterRuntimeExternalAgentServiceServer(g, externalAgentSvc)
	runtimev1.RegisterRuntimeAuthServiceServer(g, authSvc)
	runtimev1.RegisterRuntimeServiceControlServiceServer(g, runtimeControlSvc)
	runtimev1.RegisterRuntimeAccountServiceServer(g, accountSvc)
	runtimev1.RegisterRuntimeRealmRealtimeServiceServer(g, realmRealtimeSvc)
	appOptions := []appservice.Option{
		appservice.WithAppStorageDataRoot(cfg.DataRootRef),
		appservice.WithRuntimeAccountProjectionProvider(accountSvc),
		appservice.WithAuditStore(auditStore),
	}
	if cfg.DataRootRef != "" {
		appOptions = append(appOptions, appservice.WithAppStorageStateDirectory(filepath.Dir(cfg.LocalStatePath)))
	}
	if protected != nil && localAppKernel != nil {
		catalog, coordinator := composeVerifiedAppPackages(context.Background(), logger, localAppKernel, auditStore)
		if coordinator != nil {
			if protected.ManagedWebCarrierResolver != nil {
				coordinator.SetManagedWebCarrierResolver(protected.ManagedWebCarrierResolver)
			}
			appInstallCoordinator = coordinator
			appOptions = append(appOptions,
				appservice.WithApprovedAppCatalogProvider(catalog),
				appservice.WithAppInstallCoordinator(coordinator),
			)
		}
		if protected.ManagedWebCarrierResolver != nil {
			appOptions = append(appOptions, appservice.WithManagedWebCarrierResolver(protected.ManagedWebCarrierResolver))
		}
	}
	if bundledRoot := strings.TrimSpace(cfg.AppBundledArtifactsRoot); bundledRoot != "" {
		loadStarted := time.Now()
		var formalAppReleases appservice.FormalAppReleaseResolver
		var releaseErr error
		sourceDevelopment := protected != nil && protected.SourceLocalDevelopment
		if sourceDevelopment {
			formalAppReleases, releaseErr = appservice.NewSourceDevelopmentAppResolver(bundledRoot)
		} else {
			formalAppReleases, releaseErr = appservice.NewManifestFormalAppReleaseResolver(bundledRoot)
		}
		if releaseErr != nil {
			return nil, fmt.Errorf("load formal App registered releases: %w", releaseErr)
		}
		logger.Info("platform App inputs loaded", "source_development", sourceDevelopment, "duration_ms", time.Since(loadStarted).Milliseconds())
		if sourceDevelopment {
			appOptions = append(appOptions, appservice.WithSourceDevelopmentAppResolver(formalAppReleases))
		} else {
			appOptions = append(appOptions, appservice.WithFormalAppReleaseResolver(formalAppReleases))
		}
	}
	if protected != nil {
		if protected.PerUserRuntime {
			appOptions = append(appOptions, appservice.WithPerUserRuntimeRebind(true))
		}
		if protected.DirectLocalAppLaunches != nil {
			appOptions = append(appOptions,
				appservice.WithDirectLocalDevelopmentAuthority(localDevelopmentStore, protected.DirectLocalAppLaunches, artifactStore),
				appservice.WithLocalAppKernel(localAppKernel),
			)
		} else {
			appOptions = append(appOptions,
				appservice.WithLocalDevelopmentAuthority(localDevelopmentStore, protected.LocalAppLaunches, protected.LocalDevelopmentVerifier, artifactStore),
				appservice.WithLocalAppKernel(localAppKernel),
			)
		}
	}
	if protected != nil && protected.NativeAssetReveals != nil {
		appOptions = append(appOptions, appservice.WithNativeAssetReveals(protected.NativeAssetReveals))
	}
	appSvc := appservice.New(logger, appOptions...)
	aiSvc.SetLocalAppAudioSource(appSvc.OpenOwnedAudioPreparationSource)
	if protected != nil && localAppKernel != nil {
		if err := appSvc.ReconcileLocalDevelopmentKernel(context.Background()); err != nil {
			return nil, fmt.Errorf("reconcile local-development authority with local-app kernel: %w", err)
		}
	}
	authSvc.SetLocalAppSessionOpener(appSvc)
	agentSvc.SetLocalAppIngressRevalidator(appSvc)
	var activityRegistrations appactivity.RegistrationResolver = unavailableActivityRegistrations{}
	if localAppKernel != nil {
		activityRegistrations = kernelActivityRegistrations{registrations: localAppKernel.Registrations()}
	}
	activitySvc := appactivity.New(appactivity.Options{
		Backend: backend, Registrations: activityRegistrations, Agents: agentSvc, Revalidator: appSvc, Logger: logger,
	})
	agentSvc.SetAppActivityNotifier(activitySvc)
	var integrationSecrets connectorservice.SecretStore
	var integrationSources integrationRegistrations
	if protected != nil {
		integrationSecrets = protected.ConnectorSecrets
	}
	if localAppKernel != nil {
		integrationSources.store = localAppKernel.Registrations()
		integrationSources.remoteSubjectLive = appSvc.RemoteAppSubjectLive
	}
	integrationSvc, err := integration.New(integration.Options{Backend: backend, Audit: auditStore, Logger: logger, Secrets: integrationSecrets, Revalidator: appSvc, Registrations: integrationSources, DesktopTransport: accountservice.VerifiedDesktopTransport, Assets: appSvc})
	if err != nil {
		return nil, fmt.Errorf("initialize Integration owner: %w", err)
	}

	artifactSvc := runtimeartifactservice.New(
		artifactStore,
		logger,
		runtimeartifactservice.WithProtectedGeneratedVoiceAuthorizer(agentSvc),
	)
	var appOwnerAdmission protectedAppOwnerAdmission
	if localAppKernel != nil {
		registrations := localAppKernel.Registrations()
		appOwnerAdmission = func(ctx context.Context, appID string) bool {
			statuses, err := registrations.ListStatuses(ctx)
			if err != nil {
				return false
			}
			for _, status := range statuses {
				if status.AppID == appID && status.State == localappkernel.RegistrationStateActive && status.CurrentHostBound && status.Available {
					return true
				}
			}
			return false
		}
	}
	if protected != nil {
		protectedGRPCServer = newProtectedDesktopRPCServer(runtimeControlSvc, authSvc, accountSvc, realmRealtimeSvc, auditSvc, localSvc, aiSvc, agentSvc, connSvc, externalAgentSvc, appSvc, appSvc, artifactSvc, protected.DesktopSessions, accountSvc, appOwnerAdmission, appSvc, rpcRegistry, desktopRefusals)
		runtimev1.RegisterRuntimeAppPackageServiceServer(protectedGRPCServer, appSvc)
		// @nimi-authority: rule.nimi.runtime.security-core.external-executor-app-isolation
		// ExternalExecutor management is exposed ONLY on the verified Desktop
		// control transport, never on localAppGRPCServer or remote access.
		runtimev1.RegisterRuntimeExternalExecutorServiceServer(protectedGRPCServer, externalExecSvc)
		localAppGRPCServer = newProtectedLocalAppRPCServer(runtimeControlSvc, authSvc, accountSvc, realmRealtimeSvc, localSvc, aiSvc, agentSvc, appSvc, rpcRegistry, localAppRefusals)
		runtimev1.RegisterRuntimeAppActivityServiceServer(protectedGRPCServer, activitySvc)
		runtimev1.RegisterRuntimeAppActivityServiceServer(localAppGRPCServer, activitySvc)
		runtimev1.RegisterRuntimeIntegrationServiceServer(protectedGRPCServer, integrationSvc)
		runtimev1.RegisterRuntimeIntegrationServiceServer(localAppGRPCServer, integrationSvc)
		runtimev1.RegisterAgentSessionServiceServer(protectedGRPCServer, agentSessionSvc)
		runtimev1.RegisterAgentSessionServiceServer(localAppGRPCServer, agentSessionSvc)
	}
	activitySvc.StartRetention()
	appSvc.RegisterInternalConsumer("runtime.agent", agentSvc.ConsumePublicChatAppMessage)
	agentSvc.SetPublicChatAppEmitter(func(ctx context.Context, req *runtimev1.SendAppMessageRequest) (*runtimev1.SendAppMessageResponse, error) {
		if req == nil {
			return appSvc.SendAppMessage(ctx, req)
		}
		return appSvc.SendAppMessage(appservice.WithTrustedInternalCaller(ctx, req.GetFromAppId()), req)
	})
	runtimev1.RegisterRuntimeAppServiceServer(g, appSvc) // Phase 2 Draft
	runtimev1.RegisterRuntimeDevelopmentServiceServer(g, appSvc)

	runtimev1.RegisterRuntimeArtifactServiceServer(g, artifactSvc)
	remoteDispatcher := newRemoteDispatcher(appSvc, appOwnerAdmission, rpcRegistry)
	var remoteInstance protectedlocal.Identifier
	if protected != nil && protected.DesktopSessions != nil {
		remoteInstance = protected.DesktopSessions.OperationSessionID()
	}
	remoteAccessSvc := remoteaccess.New(accountSvc, localAppKernel, remoteInstance, remoteDispatcher.dispatch, logger, auditStore)
	appSvc.SetLocalDevelopmentWebPeers(remoteAccessSvc)
	remoteDispatcher.register(accountSvc, &runtimev1.RuntimeAccountService_ServiceDesc)
	remoteDispatcher.register(aiSvc, &runtimev1.RuntimeAiService_ServiceDesc)
	remoteDispatcher.register(aiSvc, &runtimev1.RuntimeAiRealtimeService_ServiceDesc)
	remoteDispatcher.register(appSvc, &runtimev1.RuntimeAppService_ServiceDesc)
	if agentSessionSvc != nil {
		remoteDispatcher.register(agentSessionSvc, &runtimev1.AgentSessionService_ServiceDesc)
	}
	remoteDispatcher.register(agentSvc, &runtimev1.RuntimeAgentService_ServiceDesc)
	remoteDispatcher.register(activitySvc, &runtimev1.RuntimeAppActivityService_ServiceDesc)
	remoteDispatcher.register(integrationSvc, &runtimev1.RuntimeIntegrationService_ServiceDesc)
	remoteDispatcher.register(runtimeControlSvc, &runtimev1.RuntimeServiceControlService_ServiceDesc)
	remoteDispatcher.register(remoteAccessSvc, &runtimev1.RuntimeRemoteAccessService_ServiceDesc)
	runtimev1.RegisterRuntimeRemoteAccessServiceServer(g, remoteAccessSvc)
	if protectedGRPCServer != nil {
		runtimev1.RegisterRuntimeRemoteAccessServiceServer(protectedGRPCServer, remoteAccessSvc)
	}
	rootHandoff := &productControlRuntimeRootHandoff{
		registry: rpcRegistry, ai: aiSvc, agent: agentSvc, cognition: cognitionSvc, backend: backend, appCatalog: appSvc, appActivity: activitySvc, integrations: integrationSvc, agentSessions: agentSessionSvc,
	}
	if appInstallCoordinator != nil {
		rootHandoff.appPackages = appInstallCoordinator
	}
	localSvc.SetProductControlRootHandoff(rootHandoff)
	if err := localSvc.SetProductControlCheckSyncRuntimeOwners(productControlCheckSyncOwners(cfg, localAppKernel, cognitionSvc, appSvc, accountSvc, agentSvc)); err != nil {
		return nil, fmt.Errorf("compose fixed Runtime Check & Sync owners: %w", err)
	}
	// Recovery belongs to Product Control startup, not optional engine-manager
	// construction. An unavailable manager is projected as one owner result and
	// must not suppress reconciliation of the remaining fixed owners.
	if err := localSvc.RecoverProductControlCheckSync(); err != nil {
		logger.Warn("automatic Product Control Check & Sync admission failed", "error", err)
	}
	// Every reference owner has recovered: transfer intents were reconciled
	// from durable state, Scenario Jobs interrupted by the restart were
	// terminated by their owner, and Check & Sync has admitted the inventory.
	// Only now may ModelAsset reclamation run.
	localSvc.OpenModelAssetReclamation()

	s := &Server{
		addr:                  addr,
		state:                 state,
		logger:                logger,
		grpcServer:            g,
		protectedServer:       protectedGRPCServer,
		localAppServer:        localAppGRPCServer,
		healthServer:          h,
		rpcRegistry:           rpcRegistry,
		auditStore:            auditStore,
		aiObservation:         aiObservation,
		accountService:        accountSvc,
		authService:           authSvc,
		aiSvc:                 aiSvc,
		externalExecRegistry:  externalExecRegistry,
		externalExecService:   externalExecSvc,
		appService:            appSvc,
		localService:          localSvc,
		persistenceBackend:    backend,
		cognitionV1Owner:      cognitionSvc,
		agentService:          agentSvc,
		agentSessionService:   agentSessionSvc,
		appActivityService:    activitySvc,
		integrationService:    integrationSvc,
		realmRealtimeService:  realmRealtimeSvc,
		localDevelopmentStore: localDevelopmentStore,
		localAppKernel:        localAppKernel,
		appInstallCoordinator: appInstallCoordinator,
		remoteAccessService:   remoteAccessSvc,
	}
	s.SyncServingState()
	if protected != nil && protected.PeerRejections != nil {
		// Listener refusals reach the audit plane only once the Runtime is fully
		// composed; earlier ones keep the platform's native diagnostics.
		protected.PeerRejections.SetPeerRejectionObserver(func(rejection protectedlocal.PeerRejection) {
			if rejection.Transport == protectedlocal.PeerRejectionTransportLocalApp {
				localAppRefusals.recordPeerRejection(rejection)
				return
			}
			desktopRefusals.recordPeerRejection(rejection)
		})
	}
	keepLocalDevelopmentStore = true
	keepLocalService = true
	keepBackend = true
	keepAIObservation = true
	remoteAccessSvc.Start()
	return s, nil
}

func (s *Server) AuditStore() *auditlog.Store {
	return s.auditStore
}

func (s *Server) AccountService() *accountservice.Service {
	return s.accountService
}

func (s *Server) AIService() *aiservice.Service {
	return s.aiSvc
}

func (s *Server) AppService() *appservice.Service {
	return s.appService
}

// LocalService returns the in-process local runtime service for engine
// manager injection.
func (s *Server) LocalService() *localservice.Service {
	return s.localService
}

func (s *Server) AgentService() *runtimeagentservice.Service {
	return s.agentService
}

func (s *Server) AgentSessionService() *agentsession.Service {
	return s.agentSessionService
}

// ExternalExecutorService returns the wired RuntimeExternalExecutorService.
func (s *Server) ExternalExecutorService() *externalexecservice.Service {
	if s == nil {
		return nil
	}
	return s.externalExecService
}

// ExternalExecutorRegistry returns the wired ExternalExecutor adapter registry.
func (s *Server) ExternalExecutorRegistry() *externalexec.Registry {
	if s == nil {
		return nil
	}
	return s.externalExecRegistry
}

// NewDefaultExternalExecutorRegistry constructs an ExternalExecutor adapter
// registry populated with all built-in ExternalExecutor dialects:
// ollama (EndpointInspector + TextEmbedExecutor),
// comfyui_server (EndpointInspector + MediaJobExecutor), and
// comfy_api_v2 (EndpointInspector + MediaJobExecutor).
func NewDefaultExternalExecutorRegistry() (*externalexec.Registry, error) {
	reg := externalexec.NewRegistry()
	ollamaAdapter := ollama.NewAdapter()
	comfyServerAdapter := comfyui.NewServerAdapter()
	comfyV2Adapter := comfyui.NewV2Adapter()
	if err := errors.Join(
		reg.RegisterInspector(ollamaAdapter),
		reg.RegisterTextEmbed(ollamaAdapter.Kind(), ollamaAdapter),
		reg.RegisterInspector(comfyServerAdapter),
		reg.RegisterMediaJob(comfyServerAdapter.Kind(), comfyServerAdapter),
		reg.RegisterInspector(comfyV2Adapter),
		reg.RegisterMediaJob(comfyV2Adapter.Kind(), comfyV2Adapter),
	); err != nil {
		return nil, err
	}
	return reg, nil
}

func migrateLegacyRemoteModelCatalogIDs(
	ctx context.Context,
	logger *slog.Logger,
	connStore *connectorservice.ConnectorStore,
	modelCatalog *aicatalog.Resolver,
	aiConfigStore *aiconfig.SQLiteStore,
	aiSvc *aiservice.Service,
) error {
	if connStore == nil || modelCatalog == nil {
		return nil
	}
	svgMigrated, err := connStore.MigrateLegacyRemoteModelCatalogIDs(modelCatalog)
	if err != nil {
		if logger != nil {
			logger.Warn("skipping legacy remoteModelCatalogId migration because connector registry could not be read", "error", err)
		}
		return nil
	}
	rewriter, err := connectorservice.NewLegacyRemoteModelCatalogMigrator(connStore, modelCatalog)
	if err != nil {
		if logger != nil {
			logger.Warn("skipping legacy remoteModelCatalogId migration because connector migrator could not be initialized", "error", err)
		}
		return nil
	}
	var configMigrated int
	if aiConfigStore != nil {
		configMigrated, err = aiConfigStore.MigrateRemoteModelCatalogIDsWithLogger(ctx, logger, rewriter)
		if err != nil {
			return fmt.Errorf("migrate runtime_ai_config remoteModelCatalogId: %w", err)
		}
	}
	var voiceMigrated int
	if aiSvc != nil {
		voiceMigrated, err = aiSvc.MigrateLegacyRemoteModelCatalogIDs(rewriter)
		if err != nil {
			return fmt.Errorf("migrate voice asset remoteModelCatalogId: %w", err)
		}
	}
	if logger != nil && (svgMigrated > 0 || configMigrated > 0 || voiceMigrated > 0) {
		logger.Info("migrated legacy remoteModelCatalogId references",
			"connector_svg_authors", svgMigrated,
			"ai_config_rows", configMigrated,
			"voice_assets", voiceMigrated,
		)
	}
	return nil
}
