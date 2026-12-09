package engine

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var ErrManagedImageBackendMaterializationRequired = errors.New("managed image backend package materialization requires local environment dependency confirmation")

// ErrEngineNotRunning identifies an idempotent stop target that is already
// absent from the Manager. Callers that own a private execution lifecycle can
// distinguish this from a Supervisor failure to terminate a tracked process
// tree.
var ErrEngineNotRunning = errors.New("engine is not running")
var ErrEngineManagerStopped = errors.New("engine manager is stopped")
var ErrEngineManagerDataRootQuiesced = errors.New("engine manager data-root admission is closed")
var ErrEngineRegistryReconciliationRequired = errors.New("engine registry requires Check & Sync reconciliation")

// ErrEngineBinaryDependencyNotReady is returned when a managed engine package
// has not been admitted by the local environment dependency state machine. It
// is intentionally not repaired here: first network/heavy materialization must
// run through Runtime local environment job control.
var ErrEngineBinaryDependencyNotReady = errors.New("engine binary dependency is not ready: local environment dependency confirmation required")

// ErrManagedRootUnresolved is returned when the engine manager is constructed
// without a usable K-CFG-018 data-plane root. Managed engine/dependency
// materialization fails closed rather than falling back to a home-directory
// install root. (K-CFG-018, K-LENG-004)
var ErrManagedRootUnresolved = errors.New("managed engine install root unresolved: product setup must record a nimi_data data root")

// ManagedRoots carries the K-CFG-018 data-plane install roots the engine
// manager materializes under. Both roots are resolved from the Runtime config
// dataRootRef / managedRoots and injected at construction; there is no
// home-directory fallback. (K-CFG-018, K-LENG-028)
type ManagedRoots struct {
	FixedService bool
	// PrivateState is the service-owned partition already bound by Product Control.
	PrivateState string
	// Environments is the data-plane `environments` root: native engine
	// packages, the managed Python interpreter, immutable dependency profiles,
	// and the engine binary registry.
	Environments string
	// Dependencies is the data-plane `dependencies` root: standalone
	// downloaded dependency payloads — the `uv` tool and the shared
	// accelerator/CUDA runtime.
	Dependencies string
	// RegistryPath optionally locates a source installation's engine inventory
	// while its engine packages remain under Environments.
	RegistryPath string
}

// Manager is the facade for engine lifecycle management.
type Manager struct {
	nativeSetupMu   sync.Mutex
	slotLockMu      sync.Mutex
	slotLockRelease func()
	fixedService    bool
	privateState    string
	privateHandle   *os.File
	logger          *slog.Logger
	baseDir         string
	depsDir         string
	registry        *Registry
	onState         StateChangeFunc

	speechModelsPath                  string
	speechQwen3TTSPackageSetRoot      string
	speechQwen3ASRPackageSetRoot      string
	runtimeWorkRoot                   string
	managedImageBackendsPath          string
	sharedAcceleratorDependenciesPath string
	managedImageBackend               *ManagedImageBackendConfig

	mu                         sync.RWMutex
	uvToolMu                   sync.Mutex
	espeakNGMu                 sync.Mutex
	mediaCodecMu               sync.Mutex
	cuda12Install              chan struct{}
	cuda13Install              chan struct{}
	pythonRuntimeMu            sync.Mutex
	pythonProfileMu            sync.Mutex
	pythonProfileLocks         map[string]chan struct{}
	pythonProfileVerifications map[string]pythonDependencyProfileVerificationCacheEntry
	verifiedFileProofs         verifiedFileProofCache
	llamaBundleCache           llamaLoaderBundleCache
	mediaCodecCache            mediaCodecHotCache
	supervisors                map[EngineKind]*Supervisor
	retiring                   map[EngineKind]*Supervisor
	starting                   map[EngineKind]bool
	stopped                    bool
	dataRootAdmissionClosed    bool
	startStateChanged          chan struct{}
	// lifetime ends when StopAll begins and cancels engine starts in flight.
	lifetime    context.Context
	endLifetime context.CancelFunc
}

// NewManager creates a new engine manager.
//
// roots carries the K-CFG-018 data-plane install roots. roots.Environments is
// the engine/runtime-environment install root (formerly the hardcoded
// ~/.nimi/engines tree); roots.Dependencies is the downloaded-payload root for
// the uv tool and the shared accelerator runtime. Both must be absolute paths
// resolved from the Runtime config data root; an empty Environments root fails
// closed with ErrManagedRootUnresolved rather than guessing a home-directory
// path. (K-CFG-018, K-LENG-004, K-LENG-028)
func NewManager(logger *slog.Logger, roots ManagedRoots, onState StateChangeFunc) (_ *Manager, resultErr error) {
	if logger == nil {
		logger = slog.Default()
	}
	baseDir := strings.TrimSpace(roots.Environments)
	if baseDir == "" {
		return nil, fmt.Errorf("create engine manager: %w", ErrManagedRootUnresolved)
	}
	if !filepath.IsAbs(baseDir) {
		return nil, fmt.Errorf("create engine manager: environments root %q is not an absolute path: %w", baseDir, ErrManagedRootUnresolved)
	}
	depsDir := strings.TrimSpace(roots.Dependencies)
	if depsDir == "" {
		return nil, fmt.Errorf("create engine manager: %w", ErrManagedRootUnresolved)
	}
	if !filepath.IsAbs(depsDir) {
		return nil, fmt.Errorf("create engine manager: dependencies root %q is not an absolute path: %w", depsDir, ErrManagedRootUnresolved)
	}

	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return nil, fmt.Errorf("create environments root directory: %w", err)
	}
	if err := ensureSharedOwnedDirMode(baseDir); err != nil {
		return nil, fmt.Errorf("prepare environments root directory permissions: %w", err)
	}
	if err := os.MkdirAll(depsDir, 0o755); err != nil {
		return nil, fmt.Errorf("create dependencies root directory: %w", err)
	}
	if err := ensureSharedOwnedDirMode(depsDir); err != nil {
		return nil, fmt.Errorf("prepare dependencies root directory permissions: %w", err)
	}

	var slotLockRelease func()
	if strings.TrimSpace(roots.PrivateState) != "" {
		var lockErr error
		slotLockRelease, lockErr = acquireEnvironmentSlotSharedLock(baseDir)
		if lockErr != nil {
			return nil, fmt.Errorf("acquire shared engine slot lock: %w", lockErr)
		}
		defer func() {
			if resultErr != nil {
				slotLockRelease()
			}
		}()
	}

	var handle *os.File
	if roots.FixedService {
		expected := filepath.Join(filepath.Dir(baseDir), "core")
		if !sameManagedPath(roots.PrivateState, expected) || filepath.Base(baseDir) != "environments" || !sameManagedPath(filepath.Dir(depsDir), filepath.Dir(baseDir)) {
			return nil, fmt.Errorf("fixed engine partition: %w", ErrManagedRootUnresolved)
		}
		var err error
		handle, err = openPrivateEngineState(expected)
		if err != nil {
			return nil, err
		}
		defer func() {
			if resultErr != nil {
				_ = handle.Close()
			}
		}()
	}
	registryPath := roots.RegistryPath
	if roots.FixedService || registryPath == "" {
		registryPath = filepath.Join(baseDir, "registry.json")
	} else if !filepath.IsAbs(registryPath) {
		return nil, fmt.Errorf("engine registry path must be absolute: %w", ErrManagedRootUnresolved)
	}
	registry, err := openRegistry(baseDir, registryPath)
	if err != nil {
		return nil, fmt.Errorf("load engine registry: %w", err)
	}
	// Engines a previous instance of this slot left running end before any engine starts.
	// Keep supervised.pid / .meta.json under slot-private state when configured so
	// starting a dev/* slot never terminates fixed-service supervised engines.
	reclaimStaleSupervisedProcesses(logger, resolveSupervisedStateRoot(roots.PrivateState, baseDir))

	lifetime, endLifetime := context.WithCancel(context.Background())
	mgr := &Manager{
		slotLockRelease:                   slotLockRelease,
		fixedService:                      roots.FixedService,
		privateState:                      roots.PrivateState,
		privateHandle:                     handle,
		lifetime:                          lifetime,
		endLifetime:                       endLifetime,
		logger:                            logger,
		baseDir:                           baseDir,
		depsDir:                           depsDir,
		registry:                          registry,
		onState:                           onState,
		managedImageBackendsPath:          filepath.Join(baseDir, "managed-image-backends"),
		sharedAcceleratorDependenciesPath: filepath.Join(depsDir, "accelerator-dependencies"),
		pythonProfileLocks:                make(map[string]chan struct{}),
		pythonProfileVerifications:        make(map[string]pythonDependencyProfileVerificationCacheEntry),
		supervisors:                       make(map[EngineKind]*Supervisor),
		retiring:                          make(map[EngineKind]*Supervisor),
		starting:                          make(map[EngineKind]bool),
		startStateChanged:                 make(chan struct{}),
	}
	if err := mgr.sweepReleaseArchives(); err != nil {
		logger.Warn("startup release archive sweep pending", "error", err)
	}
	return mgr, nil
}

func (m *Manager) supervisedStateRoot() string {
	if m == nil {
		return ""
	}
	return resolveSupervisedStateRoot(m.privateState, m.baseDir)
}

func resolveSupervisedStateRoot(privateState, baseDir string) string {
	if trimmed := strings.TrimSpace(privateState); trimmed != "" && filepath.IsAbs(trimmed) {
		return filepath.Join(trimmed, "supervised")
	}
	return baseDir
}

func (m *Manager) releaseSlotUseLock() bool {
	if m == nil {
		return false
	}
	m.slotLockMu.Lock()
	release := m.slotLockRelease
	m.slotLockRelease = nil
	m.slotLockMu.Unlock()
	if release == nil {
		return false
	}
	release()
	return true
}

func (m *Manager) reacquireSlotUseLockIfRunning() {
	if m == nil || strings.TrimSpace(m.baseDir) == "" {
		return
	}
	m.mu.RLock()
	stopped := m.stopped
	m.mu.RUnlock()
	if stopped {
		return
	}
	m.slotLockMu.Lock()
	defer m.slotLockMu.Unlock()
	if m.slotLockRelease != nil {
		return
	}
	if release, err := acquireEnvironmentSlotSharedLock(m.baseDir); err == nil {
		m.slotLockRelease = release
	}
}

// fileProofCache returns the single shared verified-file proof store owned by
// this Manager and consumed by all execution hosts.
func (m *Manager) fileProofCache() *verifiedFileProofCache {
	if m == nil {
		return nil
	}
	return &m.verifiedFileProofs
}

func (m *Manager) mediaCodecHotCache() *mediaCodecHotCache {
	if m == nil {
		return nil
	}
	return &m.mediaCodecCache
}

// SeedVerifiedFileProofs records strong file-identity proofs verified by
// localservice (on startup restore, import, download, Check & Sync, or first
// admission) so cold-start and hot-path execution across all hosts can reuse
// them without re-hashing unchanged files.
func (m *Manager) SeedVerifiedFileProofs(proofs ...VerifiedFileProof) {
	if m == nil {
		return
	}
	m.verifiedFileProofs.seed(proofs...)
}

// InvalidateVerifiedFileProofs clears cached file-identity proofs for one
// ModelAsset (or all assets when modelAssetID is empty).
func (m *Manager) InvalidateVerifiedFileProofs(modelAssetID string) {
	if m == nil {
		return
	}
	m.verifiedFileProofs.invalidateAsset(modelAssetID)
}

// SetSupervisorForTesting allows higher-level package tests to seed a managed
// supervisor without mutating unexported fields via reflection.
func (m *Manager) SetSupervisorForTesting(kind EngineKind, supervisor *Supervisor) {
	m.mu.Lock()
	if supervisor == nil {
		delete(m.supervisors, kind)
	} else {
		m.supervisors[kind] = supervisor
	}
	m.mu.Unlock()
}

// SetSpeechPaths injects Runtime-verified speech materialization records into
// the supervised speech host. The roots come from selected python.package-set
// records; startup must fail closed when they are absent.
func (m *Manager) SetSpeechPaths(modelsPath string, qwen3TTSPackageSetRoot string, qwen3ASRPackageSetRoot string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.speechModelsPath = strings.TrimSpace(modelsPath)
	m.speechQwen3TTSPackageSetRoot = strings.TrimSpace(qwen3TTSPackageSetRoot)
	m.speechQwen3ASRPackageSetRoot = strings.TrimSpace(qwen3ASRPackageSetRoot)
}

// SetRuntimeWorkRoot binds transient supervised-engine work to Runtime-owned
// state. Protected callers derive this root from the verified service state
// path; it is never accepted from an engine request or inherited environment.
func (m *Manager) SetRuntimeWorkRoot(root string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.runtimeWorkRoot = strings.TrimSpace(root)
}

func (m *Manager) applySpeechPaths(cfg EngineConfig) EngineConfig {
	if cfg.Kind != EngineSpeech {
		return cfg
	}
	m.mu.RLock()
	modelsPath := strings.TrimSpace(m.speechModelsPath)
	ttsPackageSetRoot := strings.TrimSpace(m.speechQwen3TTSPackageSetRoot)
	asrPackageSetRoot := strings.TrimSpace(m.speechQwen3ASRPackageSetRoot)
	runtimeWorkRoot := strings.TrimSpace(m.runtimeWorkRoot)
	m.mu.RUnlock()
	if cfg.ModelsPath == "" {
		cfg.ModelsPath = modelsPath
	}
	// An explicit Host root marks a capability-scoped composition. Empty
	// sibling Driver roots are intentional there and must not be repopulated
	// from the aggregate defaults as cross-capability prefetch.
	if strings.TrimSpace(cfg.SpeechHostPackageSetRoot) == "" {
		if cfg.SpeechQwen3TTSPackageSetRoot == "" {
			cfg.SpeechQwen3TTSPackageSetRoot = ttsPackageSetRoot
		}
		if cfg.SpeechQwen3ASRPackageSetRoot == "" {
			cfg.SpeechQwen3ASRPackageSetRoot = asrPackageSetRoot
		}
	}
	if cfg.SpeechDriverWorkRoot == "" && runtimeWorkRoot != "" {
		cfg.SpeechDriverWorkRoot = filepath.Join(runtimeWorkRoot, "speech-driver")
	}
	return cfg
}

// EnsureEngine verifies the engine binary/environment is available.
// Llama is read-only here: first materialization is owned by
// EnsureEngineBinaryDependency, which is called by local environment jobs.
func (m *Manager) EnsureEngine(ctx context.Context, cfg EngineConfig) (EngineConfig, error) {
	cfg = m.applySpeechPaths(cfg)
	switch cfg.Kind {
	case EngineLlama:
		return m.requireLlamaBinaryDependency(cfg)
	case EngineSpeech:
		return ensureSpeech(ctx, m.baseDir, cfg)
	default:
		return cfg, fmt.Errorf("unknown engine kind: %s", cfg.Kind)
	}
}

// RequireEngineBinaryDependency verifies that a native engine package has
// already been materialized and recorded. It never downloads or repairs.
func (m *Manager) RequireEngineBinaryDependency(ctx context.Context, cfg EngineConfig) (EngineConfig, error) {
	_ = ctx
	if err := m.verifyExecutionState(); err != nil {
		return cfg, err
	}
	switch cfg.Kind {
	case EngineLlama:
		return m.requireLlamaBinaryDependency(cfg)
	case EngineAudioCPP:
		return m.requireAudioCppBinaryDependency(cfg)
	case EngineONNXRuntime:
		return m.requireONNXRuntimeBinaryDependency(cfg)
	case EngineSherpaONNX:
		return m.requireSherpaONNXBinaryDependency(cfg)
	case EngineMLX:
		if cfg.Version != MLXPackageVersion {
			return cfg, fmt.Errorf("unsupported MLX version %q", cfg.Version)
		}
		supply, err := InspectBundledInferencePackage(EngineMLX)
		cfg.BinaryPath = supply.BinaryPath
		return cfg, err
	default:
		return cfg, fmt.Errorf("engine binary dependency readiness is not admitted for %s", cfg.Kind)
	}
}

func (m *Manager) EnsureEngineBinaryDependency(ctx context.Context, cfg EngineConfig) (EngineBinaryDependencyStatus, error) {
	if err := m.verifyExecutionState(); err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	m.nativeSetupMu.Lock()
	defer m.nativeSetupMu.Unlock()
	switch cfg.Kind {
	case EngineLlama:
		ensured, err := m.ensureLlama(ctx, cfg)
		if err != nil {
			return EngineBinaryDependencyStatus{}, err
		}
		entry := m.registry.Get(EngineLlama, ensured.Version)
		if entry == nil {
			return EngineBinaryDependencyStatus{}, fmt.Errorf("llama registry entry missing after materialization")
		}
		if strings.TrimSpace(entry.BinaryPath) == "" {
			return EngineBinaryDependencyStatus{}, fmt.Errorf("llama registry entry missing binary path after materialization")
		}
		preferredAssetName, err := preferredLlamaAssetNameForCurrentHost(ensured.Version)
		if err != nil {
			return EngineBinaryDependencyStatus{}, err
		}
		if err := verifyLlamaRegistryEntryWithCache(&m.llamaBundleCache, entry, preferredAssetName); err != nil {
			return EngineBinaryDependencyStatus{}, fmt.Errorf("verify llama registry entry: %w", err)
		}
		fi, err := os.Stat(entry.BinaryPath)
		if err != nil {
			return EngineBinaryDependencyStatus{}, fmt.Errorf("verify llama binary path %s: %w", entry.BinaryPath, err)
		}
		return EngineBinaryDependencyStatus{
			Engine:           string(EngineLlama),
			Version:          strings.TrimSpace(entry.Version),
			BinaryPath:       strings.TrimSpace(entry.BinaryPath),
			BinarySizeBytes:  fi.Size(),
			SHA256:           strings.TrimSpace(entry.SHA256),
			Platform:         strings.TrimSpace(entry.Platform),
			AssetName:        strings.TrimSpace(entry.AssetName),
			AcceleratorPlane: strings.TrimSpace(entry.AcceleratorPlane),
			Detail:           "llama engine package verified from Runtime registry",
		}, nil
	case EngineAudioCPP:
		return m.ensureAudioCppBinaryDependency(ctx, cfg)
	case EngineONNXRuntime:
		return m.ensureONNXRuntimeBinaryDependency(ctx, cfg)
	case EngineSherpaONNX:
		return m.ensureSherpaONNXBinaryDependency(ctx, cfg)
	case EngineMLX:
		if cfg.Version != MLXPackageVersion {
			return EngineBinaryDependencyStatus{}, fmt.Errorf("unsupported MLX version %q", cfg.Version)
		}
		return InspectBundledInferencePackage(EngineMLX)
	default:
		return EngineBinaryDependencyStatus{}, fmt.Errorf("engine binary dependency is not admitted for %s", cfg.Kind)
	}
}

func (m *Manager) ensureLlama(ctx context.Context, cfg EngineConfig) (EngineConfig, error) {
	return m.ensureLlamaWithDownloader(m.archiveContext(ctx), cfg, DownloadBinaryWithContext)
}

func (m *Manager) ensureLlamaWithDownloader(ctx context.Context, cfg EngineConfig, download func(context.Context, string, EngineKind, string) (string, string, string, error)) (EngineConfig, error) {
	if reason := m.registry.ConflictReason(EngineLlama, cfg.Version); reason != "" {
		return cfg, fmt.Errorf("%w: engine=%s version=%s reason=%s", ErrEngineRegistryReconciliationRequired, EngineLlama, cfg.Version, reason)
	}
	preferredAssetName, preferredAssetErr := preferredLlamaAssetNameForCurrentHost(cfg.Version)
	if preferredAssetErr != nil {
		return cfg, fmt.Errorf("llama.cpp package is unsupported on the exact host backend: %w", preferredAssetErr)
	}
	// Check registry first.
	entry := m.registry.Get(EngineLlama, cfg.Version)
	if entry != nil {
		if err := verifyLlamaRegistryEntryWithCache(&m.llamaBundleCache, entry, preferredAssetName); err == nil {
			cfg.BinaryPath = entry.BinaryPath
			m.logger.Info("llama binary found in registry",
				"version", cfg.Version,
				"path", entry.BinaryPath,
			)
			return cfg, nil
		} else {
			m.logger.Info("llama binary registry entry requires owner re-verification",
				"version", cfg.Version,
				"detail", err.Error(),
			)
		}
		// Missing or unverifiable owner material is never reused implicitly. Keep
		// its durable record until the verified replacement can be committed so a
		// failed download cannot erase owner intent.
	}

	m.logger.Info("preparing llama binary", "version", cfg.Version)
	binaryPath, sha256hex, assetName, err := download(ctx, m.baseDir, EngineLlama, cfg.Version)
	if err != nil {
		return cfg, fmt.Errorf("prepare llama: %w", err)
	}

	executionSHA256 := ""
	if asset, assetErr := llamaReleaseAssetByName(cfg.Version, assetName); assetErr == nil &&
		strings.EqualFold(sha256hex, asset.BinarySHA256) && asset.ExecutionSHA256 != "" {
		executionSHA256 = asset.ExecutionSHA256
	}
	if err := m.registry.Put(&RegistryEntry{
		Engine:           EngineLlama,
		Version:          cfg.Version,
		BinaryPath:       binaryPath,
		SHA256:           sha256hex,
		ExecutionSHA256:  executionSHA256,
		Platform:         PlatformString(),
		AssetName:        assetName,
		AcceleratorPlane: llamaAcceleratorPlaneForAsset(assetName),
		InstalledAt:      time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return cfg, fmt.Errorf("persist llama registry entry version %s at %s: %w", cfg.Version, binaryPath, err)
	}

	cfg.BinaryPath = binaryPath
	return cfg, nil
}

func (m *Manager) requireLlamaBinaryDependency(cfg EngineConfig) (EngineConfig, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = DefaultLlamaConfig().Version
	}
	if m.registry == nil {
		return cfg, fmt.Errorf("%w: llama.cpp.package registry unavailable", ErrEngineBinaryDependencyNotReady)
	}
	if reason := m.registry.ConflictReason(EngineLlama, cfg.Version); reason != "" {
		return cfg, fmt.Errorf("%w: state=conflict; dependency_family=native-engine-package.llama; dependency_id=llama.cpp.package; reason=%s", ErrEngineRegistryReconciliationRequired, reason)
	}
	preferredAssetName, preferredAssetErr := preferredLlamaAssetNameForCurrentHost(cfg.Version)
	if preferredAssetErr != nil {
		return cfg, fmt.Errorf("%w: state=unsupported; dependency_family=native-engine-package.llama; dependency_id=llama.cpp.package; detail=%v", ErrEngineBinaryDependencyNotReady, preferredAssetErr)
	}
	entry := m.registry.Get(EngineLlama, cfg.Version)
	if entry == nil {
		detail := "state=needs_confirmation; dependency_family=native-engine-package.llama; dependency_id=llama.cpp.package; first_network_materialization_requires_confirmation=true"
		detail = detail + "; preferred_asset=" + preferredAssetName
		return cfg, fmt.Errorf("%w: %s", ErrEngineBinaryDependencyNotReady, detail)
	}
	if err := verifyLlamaRegistryEntryWithCache(&m.llamaBundleCache, entry, preferredAssetName); err != nil {
		return cfg, fmt.Errorf("%w: state=repair_required; dependency_family=native-engine-package.llama; dependency_id=llama.cpp.package; detail=%v", ErrEngineBinaryDependencyNotReady, err)
	}
	binaryPath := strings.TrimSpace(entry.BinaryPath)
	if m.fixedService {
		asset, err := llamaReleaseAssetByName(cfg.Version, preferredAssetName)
		if err != nil || entry.SHA256 != asset.BinarySHA256 || !sameManagedPath(binaryPath, filepath.Join(m.baseDir, string(EngineLlama), cfg.Version, llamaBinaryName())) {
			return cfg, fmt.Errorf("%w: llama version does not match the approved release", ErrEngineBinaryDependencyNotReady)
		}
		if asset.ExecutionSHA256 != "" {
			if err := verifyLlamaLoaderBundleWithCache(&m.llamaBundleCache, binaryPath, entry.SHA256, asset.ExecutionSHA256); err != nil {
				return cfg, fmt.Errorf("%w: state=repair_required; dependency_family=native-engine-package.llama; dependency_id=llama.cpp.package; detail=%v", ErrEngineBinaryDependencyNotReady, err)
			}
		}
		if err := m.verifyExecutionState(); err != nil {
			return cfg, err
		}
		cfg.WorkingDir = filepath.Dir(binaryPath)
	}
	cfg.BinaryPath = binaryPath
	return cfg, nil
}

// The private directory was validated when the engine owner acquired it.
func (m *Manager) verifyExecutionState() error {
	if !m.fixedService {
		return nil
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.privateHandle == nil {
		return ErrEngineManagerStopped
	}
	held, err := m.privateHandle.Stat()
	if err != nil {
		return err
	}
	current, err := os.Lstat(m.privateState)
	if err != nil || !os.SameFile(held, current) {
		return fmt.Errorf("fixed engine partition changed: %w", ErrManagedRootUnresolved)
	}
	return nil
}

// StartEngine starts the engine with the given configuration.
func (m *Manager) StartEngine(ctx context.Context, cfg EngineConfig) error {
	if err := m.verifyExecutionState(); err != nil {
		return err
	}
	m.mu.RLock()
	stopped := m.stopped
	dataRootAdmissionClosed := m.dataRootAdmissionClosed
	m.mu.RUnlock()
	if stopped {
		return ErrEngineManagerStopped
	}
	if dataRootAdmissionClosed {
		return ErrEngineManagerDataRootQuiesced
	}
	if err := m.beginEngineStart(cfg.Kind); err != nil {
		return err
	}
	defer m.finishEngineStart(cfg.Kind)
	m.mu.Lock()
	retiringErr := m.checkRetiringClearLocked(cfg.Kind)
	m.mu.Unlock()
	if retiringErr != nil {
		return retiringErr
	}
	// A start still in flight when StopAll begins is canceled, not awaited.
	ctx, cancelStart := context.WithCancel(ctx)
	defer cancelStart()
	if m.lifetime != nil {
		defer context.AfterFunc(m.lifetime, cancelStart)()
	}
	cfg = m.applySpeechPaths(cfg)
	cfg.SupervisedRoot = m.supervisedStateRoot()
	if cfg.Kind == EngineLlama {
		var err error
		cfg, err = m.requireLlamaBinaryDependency(cfg)
		if err != nil {
			return err
		}
	}
	if cfg.Kind == EngineLlama {
		var err error
		cfg, err = m.prepareLlamaStart(ctx, cfg)
		if err != nil {
			return err
		}
	}
	m.mu.Lock()
	if m.stopped {
		m.mu.Unlock()
		return ErrEngineManagerStopped
	}
	if m.dataRootAdmissionClosed {
		m.mu.Unlock()
		return ErrEngineManagerDataRootQuiesced
	}
	if retiringErr := m.checkRetiringClearLocked(cfg.Kind); retiringErr != nil {
		m.mu.Unlock()
		return retiringErr
	}
	existing, hasExisting := m.supervisors[cfg.Kind]
	if hasExisting {
		if existing.Status() == StatusHealthy || existing.Status() == StatusStarting {
			m.mu.Unlock()
			return fmt.Errorf("engine %s already running", cfg.Kind)
		}
	}
	m.mu.Unlock()

	if hasExisting && existing != nil {
		// A non-healthy supervisor for this engine is still present: stop it
		// and atomically hand its exit handle into m.retiring (if still alive)
		// before installing a replacement so two supervision cycles never spawn
		// the same engine concurrently.
		err := existing.Stop()
		retained := m.detachOrRetireSupervisor(cfg.Kind, existing)
		if err != nil {
			if retained {
				if m.logger != nil {
					m.logger.Warn("superseded engine supervisor still terminating after SIGKILL; deferring respawn until exit",
						"engine", cfg.Kind,
						"error", err,
					)
				}
				return fmt.Errorf("engine %s previous process is still terminating after forced stop; retry shortly", cfg.Kind)
			}
			if m.logger != nil {
				m.logger.Warn("superseded engine supervisor stop reported cleanup error after process exit; spawning fresh supervisor",
					"engine", cfg.Kind,
					"error", err,
				)
			}
		} else if retained {
			return fmt.Errorf("engine %s previous process is still terminating after forced stop; retry shortly", cfg.Kind)
		}
	}

	if m.fixedService {
		cfg.validateExecutionState = m.verifyExecutionState
	}
	sup := NewSupervisor(cfg, m.logger, m.onState)
	m.mu.Lock()
	if m.stopped || m.dataRootAdmissionClosed {
		stopped := m.stopped
		m.mu.Unlock()
		if stopped {
			return ErrEngineManagerStopped
		}
		return ErrEngineManagerDataRootQuiesced
	}
	if retiringErr := m.checkRetiringClearLocked(cfg.Kind); retiringErr != nil {
		m.mu.Unlock()
		return retiringErr
	}
	m.supervisors[cfg.Kind] = sup
	m.mu.Unlock()

	if err := sup.Start(ctx); err != nil {
		if supervisedProcessBlocksStart(sup.currentProcess()) {
			sup.ForceStop()
		}
		m.detachOrRetireSupervisor(cfg.Kind, sup)
		return err
	}
	return nil
}

// detachOrRetireSupervisor atomically transfers ownership of sup from
// m.supervisors[kind] to m.retiring[kind] under one m.mu lock whenever its OS
// process has not yet exited, leaving no window where concurrent StartEngine
// can observe both maps empty and double-spawn.
func (m *Manager) detachOrRetireSupervisor(kind EngineKind, sup *Supervisor) bool {
	if sup != nil && sup.processExitDone() != nil {
		sup.ForceStop()
	}
	m.mu.Lock()
	if current, exists := m.supervisors[kind]; exists && (sup == nil || current == sup) {
		delete(m.supervisors, kind)
	}
	var waitDone <-chan struct{}
	if sup != nil {
		waitDone = sup.processExitDone()
	}
	if waitDone != nil {
		if m.retiring == nil {
			m.retiring = make(map[EngineKind]*Supervisor)
		}
		m.retiring[kind] = sup
	}
	m.mu.Unlock()
	if waitDone == nil {
		return false
	}
	go func() {
		<-waitDone
		m.mu.Lock()
		if m.retiring[kind] == sup {
			delete(m.retiring, kind)
		}
		m.mu.Unlock()
	}()
	return true
}

// checkRetiringClearLocked checks non-blockingly whether a previously retiring
// supervisor for kind has exited. Once waitDone closes it clears the entry and
// allows respawn; while still alive it re-signals ForceStop and returns a
// retryable error without double-spawning. Caller holds m.mu.
func (m *Manager) checkRetiringClearLocked(kind EngineKind) error {
	retiring := m.retiring[kind]
	if retiring == nil {
		return nil
	}
	if retiring.processExitDone() == nil {
		delete(m.retiring, kind)
		return nil
	}
	retiring.ForceStop()
	return fmt.Errorf("engine %s previous process is still terminating after forced stop; retry shortly", kind)
}

// StopEngine stops the specified engine. If Stop reports a historical cleanup
// error after the process has already exited (waitDone closed), the supervisor
// is detached for immediate clean respawn; if the process is still alive after
// SIGKILL timeout (waitDone open), its exit handle is atomically moved from
// m.supervisors to m.retiring until exit so StartEngine cannot double-spawn.
func (m *Manager) StopEngine(kind EngineKind) error {
	m.mu.Lock()
	sup, ok := m.supervisors[kind]
	var retiringErr error
	if !ok {
		retiringErr = m.checkRetiringClearLocked(kind)
	}
	m.mu.Unlock()

	if !ok {
		if retiringErr != nil {
			return retiringErr
		}
		return fmt.Errorf("engine %s not found: %w", kind, ErrEngineNotRunning)
	}

	err := sup.Stop()
	retained := m.detachOrRetireSupervisor(kind, sup)
	if err != nil {
		if retained {
			if m.logger != nil {
				m.logger.Warn("engine supervisor process remained alive after SIGKILL; retaining exit handle until exit",
					"engine", kind,
					"error", err,
				)
			}
		} else if m.logger != nil {
			m.logger.Warn("engine supervisor stop reported cleanup error after process exit; detached for clean recovery",
				"engine", kind,
				"error", err,
			)
		}
	}
	return err
}

// StopAll ends every engine within ctx: starts in flight are canceled,
// running engines stop in parallel, and whatever still runs when ctx ends is
// killed as a process tree.
func (m *Manager) StopAll(ctx context.Context) error {
	return m.StopAllWithin(ctx, ctx)
}

// StopAllWithin allows the daemon to escalate within the remaining process
// budget and still wait for actual tree termination.
func (m *Manager) StopAllWithin(ctx, forceCtx context.Context) error {
	defer m.verifiedFileProofs.clear()
	type managedSupervisor struct {
		kind EngineKind
		sup  *Supervisor
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if forceCtx == nil {
		forceCtx = ctx
	}

	m.mu.Lock()
	m.stopped = true
	m.dataRootAdmissionClosed = true
	m.signalStartStateChangedLocked()
	m.mu.Unlock()
	if m.endLifetime != nil {
		m.endLifetime()
	}

	m.mu.Lock()
	for len(m.starting) > 0 && forceCtx.Err() == nil {
		changed := m.startStateChanged
		m.mu.Unlock()
		select {
		case <-forceCtx.Done():
		case <-changed:
		}
		m.mu.Lock()
	}
	sups := make([]managedSupervisor, 0, len(m.supervisors)+len(m.retiring))
	for kind, s := range m.supervisors {
		sups = append(sups, managedSupervisor{kind: kind, sup: s})
	}
	for kind, s := range m.retiring {
		if s != nil && s.processExitDone() != nil {
			sups = append(sups, managedSupervisor{kind: kind, sup: s})
		} else {
			delete(m.retiring, kind)
		}
	}
	m.mu.Unlock()

	var wg sync.WaitGroup
	failures := make(chan error, len(sups))
	for _, entry := range sups {
		if entry.sup == nil {
			m.removeSupervisorIfCurrent(entry.kind, nil)
			continue
		}
		wg.Add(1)
		go func(entry managedSupervisor) {
			defer wg.Done()
			if err := entry.sup.Stop(); err != nil {
				failures <- err
				return
			}
			m.removeSupervisorIfCurrent(entry.kind, entry.sup)
		}(entry)
	}
	stopped := make(chan struct{})
	go func() {
		wg.Wait()
		close(stopped)
	}()
	collect := func() error {
		close(failures)
		var errs []error
		for err := range failures {
			errs = append(errs, err)
		}
		m.mu.RLock()
		if len(m.starting) > 0 {
			errs = append(errs, errors.New("engine start cleanup remains active"))
		}
		m.mu.RUnlock()
		if len(errs) == 0 {
			m.nativeSetupMu.Lock()
			if err := m.sweepReleaseArchives(); err != nil && m.logger != nil {
				m.logger.Warn("shutdown release archive sweep pending", "error", err)
			}
			m.releaseSlotUseLock()
			if m.fixedService {
				m.mu.RLock()
				handle := m.privateHandle
				m.mu.RUnlock()
				if handle != nil {
					if err := m.verifyExecutionState(); err != nil {
						errs = append(errs, err)
					} else {
						if err := m.retirePrivateNativeVersions(); err != nil && m.logger != nil {
							m.logger.Warn("retired engine cleanup pending", "error", err)
						}
					}
					m.mu.Lock()
					m.privateHandle = nil
					errs = append(errs, handle.Close())
					m.mu.Unlock()
				}
			}
			m.nativeSetupMu.Unlock()
		}
		return errors.Join(errs...)
	}
	select {
	case <-stopped:
		return collect()
	case <-forceCtx.Done():
	}
	if m.logger != nil {
		m.logger.Warn("engine shutdown deadline reached; killing remaining engine process trees")
	}
	for _, entry := range sups {
		if entry.sup != nil {
			entry.sup.ForceStop()
		}
	}
	select {
	case <-stopped:
		return collect()
	case <-ctx.Done():
		return fmt.Errorf("engine process tree exit remains unconfirmed: %w", ctx.Err())
	}
}

func (m *Manager) QuiesceDataRoot(ctx context.Context) error {
	if m == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	type managedSupervisor struct {
		kind EngineKind
		sup  *Supervisor
	}
	m.mu.Lock()
	m.dataRootAdmissionClosed = true
	m.signalStartStateChangedLocked()
	for len(m.starting) > 0 {
		changed := m.startStateChanged
		m.mu.Unlock()
		select {
		case <-ctx.Done():
			return fmt.Errorf("wait for engine starts before data-root handoff: %w", ctx.Err())
		case <-changed:
		}
		m.mu.Lock()
	}
	supervisors := make([]managedSupervisor, 0, len(m.supervisors))
	for kind, supervisor := range m.supervisors {
		supervisors = append(supervisors, managedSupervisor{kind: kind, sup: supervisor})
	}
	retiring := make([]managedSupervisor, 0, len(m.retiring))
	for kind, supervisor := range m.retiring {
		if supervisor != nil && supervisor.processExitDone() != nil {
			retiring = append(retiring, managedSupervisor{kind: kind, sup: supervisor})
		} else {
			delete(m.retiring, kind)
		}
	}
	m.mu.Unlock()
	var errs []error
	for _, entry := range supervisors {
		if entry.sup == nil {
			m.removeSupervisorIfCurrent(entry.kind, nil)
			continue
		}
		if err := entry.sup.Stop(); err != nil {
			errs = append(errs, fmt.Errorf("stop engine %s for data-root handoff: %w", entry.kind, err))
			continue
		}
		m.removeSupervisorIfCurrent(entry.kind, entry.sup)
	}
	for _, entry := range retiring {
		waitDone := entry.sup.processExitDone()
		if waitDone == nil {
			continue
		}
		entry.sup.ForceStop()
		select {
		case <-waitDone:
		case <-ctx.Done():
			errs = append(errs, fmt.Errorf("wait for retiring engine %s exit before data-root handoff: %w", entry.kind, ctx.Err()))
		}
	}
	return errors.Join(errs...)
}

func (m *Manager) ResumeDataRootAfterAbort() {
	if m == nil {
		return
	}
	m.mu.Lock()
	if !m.stopped {
		m.dataRootAdmissionClosed = false
		m.signalStartStateChangedLocked()
	}
	m.mu.Unlock()
}

// EngineEndpoint returns the HTTP endpoint for the given engine.
func (m *Manager) EngineEndpoint(kind EngineKind) (string, error) {
	m.mu.RLock()
	sup, ok := m.supervisors[kind]
	m.mu.RUnlock()

	if !ok {
		return "", fmt.Errorf("engine %s not started", kind)
	}

	info := sup.Info()
	if info.Status != StatusHealthy {
		return "", fmt.Errorf("engine %s is %s", kind, info.Status)
	}
	return info.Endpoint, nil
}

// EngineStatus returns the status info for the given engine.
func (m *Manager) EngineStatus(kind EngineKind) (SupervisorInfo, error) {
	m.mu.RLock()
	sup, ok := m.supervisors[kind]
	m.mu.RUnlock()

	if !ok {
		return SupervisorInfo{}, fmt.Errorf("engine %s not started", kind)
	}
	return sup.Info(), nil
}

// UnhealthyEngines returns the current unhealthy state of every tracked
// Supervisor. Unlike ListEngines, it includes private execution-host kinds so
// daemon readiness can remain degraded until every affected supervised engine
// has recovered.
func (m *Manager) UnhealthyEngines() []SupervisorInfo {
	if m == nil {
		return nil
	}
	m.mu.RLock()
	supervisors := make([]*Supervisor, 0, len(m.supervisors))
	for _, supervisor := range m.supervisors {
		if supervisor != nil {
			supervisors = append(supervisors, supervisor)
		}
	}
	m.mu.RUnlock()

	result := make([]SupervisorInfo, 0, len(supervisors))
	for _, supervisor := range supervisors {
		info := supervisor.Info()
		if info.Status == StatusUnhealthy {
			result = append(result, info)
		}
	}
	sort.Slice(result, func(i, j int) bool {
		return result[i].Kind < result[j].Kind
	})
	return result
}

// ListEngines returns status info for all managed engines.
func (m *Manager) ListEngines() []SupervisorInfo {
	m.mu.RLock()
	running := make(map[EngineKind]SupervisorInfo, len(m.supervisors))
	for kind, s := range m.supervisors {
		if kind == engineManagedImageBackend || kind == engineImageExecutionHost || kind == engineVideoExecutionHost || kind == engineVisionExecutionHost || kind == engineFaceSwapExecutionHost || kind == engineTextAnnotationHost || kind == engineTextDecisionHost {
			continue
		}
		running[kind] = s.Info()
	}
	m.mu.RUnlock()

	knownKinds := []EngineKind{EngineLlama, EngineSpeech}
	result := make([]SupervisorInfo, 0, len(running)+len(knownKinds))
	seen := make(map[EngineKind]bool, len(running)+len(knownKinds))

	for _, kind := range knownKinds {
		if info, ok := running[kind]; ok {
			result = append(result, info)
		} else {
			result = append(result, m.stoppedEngineInfo(kind))
		}
		seen[kind] = true
	}

	for kind, info := range running {
		if seen[kind] {
			continue
		}
		result = append(result, info)
	}

	sort.Slice(result, func(i, j int) bool {
		return result[i].Kind < result[j].Kind
	})
	return result
}

// Registry returns the underlying engine binary registry.
func (m *Manager) Registry() *Registry {
	return m.registry
}

func (m *Manager) stoppedEngineInfo(kind EngineKind) SupervisorInfo {
	var cfg EngineConfig
	switch kind {
	case EngineLlama:
		cfg = DefaultLlamaConfig()
	case EngineSpeech:
		cfg = DefaultSpeechConfig()
	default:
		return SupervisorInfo{Kind: kind, Status: StatusStopped}
	}

	info := SupervisorInfo{
		Kind:     kind,
		Version:  cfg.Version,
		Port:     cfg.Port,
		Status:   StatusStopped,
		Endpoint: cfg.Endpoint(),
	}

	switch kind {
	case EngineLlama:
		if latest := m.latestRegistryEntry(EngineLlama); latest != nil {
			if version := strings.TrimSpace(latest.Version); version != "" {
				info.Version = version
			}
			info.BinaryPath = strings.TrimSpace(latest.BinaryPath)
			if fi, err := os.Stat(info.BinaryPath); err == nil {
				info.BinarySizeBytes = fi.Size()
			}
		}
	}

	return info
}

func (m *Manager) prepareLlamaStart(_ context.Context, cfg EngineConfig) (EngineConfig, error) {
	entry := m.registry.Get(EngineLlama, cfg.Version)
	if !llamaRegistryEntryUsesCUDA(entry) {
		return cfg, nil
	}
	status := m.ResolveSharedAcceleratorDependency(NVIDIACUDAUserSpaceRuntimeDependencyID, "llama.cpp.cuda")
	if status.State != SharedAcceleratorDependencyReadySystem && status.State != SharedAcceleratorDependencyReadyManaged {
		return cfg, fmt.Errorf("llama.cpp CUDA package requires shared accelerator dependency %s to be ready before activation: state=%s detail=%s", status.DependencyID, status.State, status.Detail)
	}
	env, err := m.SharedAcceleratorDependencyProcessEnv(NVIDIACUDAUserSpaceRuntimeDependencyID)
	if err != nil {
		return cfg, err
	}
	if len(env) > 0 {
		if cfg.CommandEnv == nil {
			cfg.CommandEnv = make(map[string]string, len(env))
		}
		for key, value := range env {
			cfg.CommandEnv[key] = value
		}
	}
	return cfg, nil
}

func (m *Manager) removeSupervisorIfCurrent(kind EngineKind, expected *Supervisor) {
	m.mu.Lock()
	defer m.mu.Unlock()
	current, exists := m.supervisors[kind]
	if !exists {
		return
	}
	if expected != nil && current != expected {
		return
	}
	delete(m.supervisors, kind)
}

func (m *Manager) beginEngineStart(kind EngineKind) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stopped {
		return ErrEngineManagerStopped
	}
	if m.dataRootAdmissionClosed {
		return ErrEngineManagerDataRootQuiesced
	}
	if m.starting[kind] {
		return fmt.Errorf("engine %s already running", kind)
	}
	if existing, ok := m.supervisors[kind]; ok {
		if existing.Status() == StatusHealthy || existing.Status() == StatusStarting {
			return fmt.Errorf("engine %s already running", kind)
		}
	}
	m.starting[kind] = true
	m.signalStartStateChangedLocked()
	return nil
}

func (m *Manager) finishEngineStart(kind EngineKind) {
	m.mu.Lock()
	delete(m.starting, kind)
	m.signalStartStateChangedLocked()
	m.mu.Unlock()
}

func (m *Manager) signalStartStateChangedLocked() {
	if m.startStateChanged != nil {
		close(m.startStateChanged)
	}
	m.startStateChanged = make(chan struct{})
}

func (m *Manager) latestRegistryEntry(kind EngineKind) *RegistryEntry {
	if m.registry == nil {
		return nil
	}
	entries := m.registry.List()
	var latest *RegistryEntry
	latestInstalledAt := ""
	latestParsed := time.Time{}
	latestHasParsed := false

	for _, entry := range entries {
		if entry == nil || entry.Engine != kind {
			continue
		}
		currentInstalledAt := strings.TrimSpace(entry.InstalledAt)
		parsed, parseErr := time.Parse(time.RFC3339, currentInstalledAt)
		if latest == nil {
			copyEntry := *entry
			latest = &copyEntry
			latestInstalledAt = currentInstalledAt
			if parseErr == nil {
				latestParsed = parsed
				latestHasParsed = true
			}
			continue
		}

		if parseErr == nil {
			if !latestHasParsed || parsed.After(latestParsed) {
				copyEntry := *entry
				latest = &copyEntry
				latestInstalledAt = currentInstalledAt
				latestParsed = parsed
				latestHasParsed = true
			}
			continue
		}

		if !latestHasParsed && currentInstalledAt > latestInstalledAt {
			copyEntry := *entry
			latest = &copyEntry
			latestInstalledAt = currentInstalledAt
		}
	}

	return latest
}
