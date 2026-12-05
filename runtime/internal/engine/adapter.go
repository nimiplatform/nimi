package engine

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// ServiceAdapter adapts Manager to the localservice.EngineManager interface.
// This avoids an import cycle between engine and local packages.
type ServiceAdapter struct {
	mgr *Manager
}

func (a *ServiceAdapter) CheckSyncManagedEnvironment(ctx context.Context, dataRoot string) []ManagedEnvironmentCheckResult {
	if a == nil || a.mgr == nil {
		return []ManagedEnvironmentCheckResult{{Kind: "environment_owner", Status: "failed", Reason: "ENVIRONMENT_MANAGER_UNAVAILABLE"}}
	}
	return a.mgr.CheckSyncManagedEnvironment(ctx, dataRoot)
}

func (a *ServiceAdapter) QuiesceDataRoot(ctx context.Context) error {
	if a == nil || a.mgr == nil {
		return nil
	}
	return a.mgr.QuiesceDataRoot(ctx)
}

func (a *ServiceAdapter) ResumeDataRootAfterAbort() {
	if a == nil || a.mgr == nil {
		return
	}
	a.mgr.ResumeDataRootAfterAbort()
}

// NewServiceAdapter creates an adapter that bridges Manager to the service layer interface.
func NewServiceAdapter(mgr *Manager) *ServiceAdapter {
	return &ServiceAdapter{mgr: mgr}
}

func (a *ServiceAdapter) SeedVerifiedFileProofs(proofs ...VerifiedFileProof) {
	if a == nil || a.mgr == nil {
		return
	}
	a.mgr.SeedVerifiedFileProofs(proofs...)
}

func (a *ServiceAdapter) InvalidateVerifiedFileProofs(modelAssetID string) {
	if a == nil || a.mgr == nil {
		return
	}
	a.mgr.InvalidateVerifiedFileProofs(modelAssetID)
}

// EngineInfo mirrors localservice.EngineInfo to avoid import.
type EngineInfoDTO struct {
	Engine  string
	Version string
	// ExecutionHostIdentity remains inside Runtime and lets the Local service
	// compare a resident private Host with the exact activated composition.
	ExecutionHostIdentity string
	Endpoint              string
	Port                  int
	Status                string
	Detail                string
	PID                   int
	Platform              string
	BinaryPath            string
	BinarySizeBytes       int64
	StartedAt             string
	LastHealthyAt         string
	ConsecutiveFailures   int
}

func (a *ServiceAdapter) ListEngines() []EngineInfoDTO {
	infos := a.mgr.ListEngines()
	result := make([]EngineInfoDTO, len(infos))
	for i, info := range infos {
		result[i] = supervisorInfoToDTO(info)
	}
	return result
}

func (a *ServiceAdapter) EnsureEngine(ctx context.Context, engineName string, version string) error {
	cfg, err := resolveEngineConfig(engineName, version, 0)
	if err != nil {
		return err
	}
	_, err = a.mgr.EnsureEngine(ctx, cfg)
	return err
}

func (a *ServiceAdapter) EnsureEngineBinaryDependency(ctx context.Context, engineName string, version string) (EngineBinaryDependencyStatus, error) {
	cfg, err := resolveEngineBinaryDependencyConfig(engineName, version)
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	return a.mgr.EnsureEngineBinaryDependency(ctx, cfg)
}

// VerifyEngineBinaryDependency performs the owner verifier without acquiring,
// repairing, or promoting material. Execution admission uses it to fresh-check
// native package evidence captured by a selected-source record.
func (a *ServiceAdapter) VerifyEngineBinaryDependency(engineName string, version string, expectedBinaryPath string) error {
	if a == nil || a.mgr == nil {
		return fmt.Errorf("engine manager is unavailable")
	}
	if strings.TrimSpace(expectedBinaryPath) == "" {
		return fmt.Errorf("expected engine binary path is required")
	}
	cfg, err := resolveEngineBinaryDependencyConfig(engineName, version)
	if err != nil {
		return err
	}
	verified, err := a.mgr.RequireEngineBinaryDependency(context.Background(), cfg)
	if err != nil {
		return err
	}
	if !sameManagedPath(verified.BinaryPath, expectedBinaryPath) {
		return fmt.Errorf("selected-source binary path does not match engine owner inventory")
	}
	return nil
}

func (a *ServiceAdapter) EnsureUVToolDependency(ctx context.Context) (UVToolDependencyStatus, error) {
	return a.mgr.EnsureUVToolDependency(ctx)
}

func (a *ServiceAdapter) EnsureESpeakNGDependency(ctx context.Context) (ESpeakNGDependencyStatus, error) {
	return a.mgr.EnsureESpeakNGDependency(ctx)
}

func (a *ServiceAdapter) EnsurePythonRuntimeDependency(ctx context.Context, uvPath string, engineName string, version string, pythonVersion string) (PythonRuntimeDependencyStatus, error) {
	return a.mgr.EnsurePythonRuntimeDependency(ctx, uvPath, engineName, version, pythonVersion)
}

func (a *ServiceAdapter) EnsurePythonDependencyProfile(ctx context.Context, uvPath string, pythonRuntimePath string, consumer string, platformTuple string, acceleratorPlane string) (PythonDependencyProfileStatus, error) {
	return a.mgr.EnsurePythonDependencyProfile(ctx, uvPath, pythonRuntimePath, consumer, platformTuple, acceleratorPlane)
}

func (a *ServiceAdapter) EnsureManagedImageBackend(ctx context.Context, cfg *ManagedImageBackendConfig) error {
	return a.mgr.EnsureManagedImageBackend(ctx, cfg)
}

func (a *ServiceAdapter) EnsureManagedImageBackendDependency(ctx context.Context, cfg *ManagedImageBackendConfig) (ManagedImageBackendDependencyStatus, error) {
	return a.mgr.EnsureManagedImageBackendDependency(ctx, cfg)
}

func (a *ServiceAdapter) StartInstalledManagedImageBackend(ctx context.Context, cfg *ManagedImageBackendConfig) error {
	return a.mgr.StartInstalledManagedImageBackend(ctx, cfg)
}

func (a *ServiceAdapter) ResolveSharedAcceleratorDependency(dependencyID string, consumerID string) SharedAcceleratorDependencyStatus {
	return a.mgr.ResolveSharedAcceleratorDependency(dependencyID, consumerID)
}

func (a *ServiceAdapter) EnsureSharedAcceleratorDependency(ctx context.Context, dependencyID string) (SharedAcceleratorDependencyStatus, error) {
	return a.mgr.EnsureSharedAcceleratorDependency(ctx, dependencyID)
}

func (a *ServiceAdapter) StartEngine(ctx context.Context, engineName string, port int, version string) error {
	cfg, err := resolveEngineConfig(engineName, version, port)
	if err != nil {
		return err
	}
	return a.StartEngineWithConfig(ctx, cfg)
}

func (a *ServiceAdapter) StartEngineWithConfig(ctx context.Context, cfg EngineConfig) error {
	if cfg.Kind == EngineLlama {
		return a.mgr.StartEngine(ctx, cfg)
	}
	ensured, err := a.mgr.EnsureEngine(ctx, cfg)
	if err != nil {
		return fmt.Errorf("ensure engine before start: %w", err)
	}
	return a.mgr.StartEngine(ctx, ensured)
}

func (a *ServiceAdapter) StopEngine(engineName string) error {
	kind, err := parseEngineKind(engineName)
	if err != nil {
		return err
	}
	return a.mgr.StopEngine(kind)
}

func (a *ServiceAdapter) EngineStatus(engineName string) (EngineInfoDTO, error) {
	kind, err := parseEngineKind(engineName)
	if err != nil {
		return EngineInfoDTO{}, err
	}
	info, err := a.mgr.EngineStatus(kind)
	if err != nil {
		return EngineInfoDTO{}, err
	}
	return supervisorInfoToDTO(info), nil
}

func supervisorInfoToDTO(info SupervisorInfo) EngineInfoDTO {
	dto := EngineInfoDTO{
		Engine:                publicEngineName(info.Kind),
		Version:               info.Version,
		ExecutionHostIdentity: info.ExecutionHostIdentity,
		Endpoint:              info.Endpoint,
		Port:                  info.Port,
		Status:                string(info.Status),
		Detail:                info.Detail,
		PID:                   info.PID,
		Platform:              PlatformString(),
		BinaryPath:            info.BinaryPath,
		BinarySizeBytes:       info.BinarySizeBytes,
		ConsecutiveFailures:   info.ConsecutiveFailures,
	}
	if !info.StartedAt.IsZero() {
		dto.StartedAt = info.StartedAt.UTC().Format(time.RFC3339)
	}
	if !info.LastHealthyAt.IsZero() {
		dto.LastHealthyAt = info.LastHealthyAt.UTC().Format(time.RFC3339)
	}
	return dto
}

func resolveEngineConfig(engineName string, version string, port int) (EngineConfig, error) {
	kind, err := parseEngineKind(engineName)
	if err != nil {
		return EngineConfig{}, err
	}

	var cfg EngineConfig
	switch kind {
	case EngineLlama:
		cfg = DefaultLlamaConfig()
	case EngineSpeech:
		cfg = DefaultSpeechConfig()
	case EngineKind("sidecar"):
		return EngineConfig{}, fmt.Errorf("engine %q is not yet supported for supervised lifecycle", engineName)
	default:
		return EngineConfig{}, fmt.Errorf("unknown engine: %s", engineName)
	}

	if version != "" {
		cfg.Version = version
	}
	if port > 0 {
		cfg.Port = port
	}
	return cfg, nil
}

func resolveEngineBinaryDependencyConfig(engineName string, version string) (EngineConfig, error) {
	var cfg EngineConfig
	switch strings.ToLower(strings.TrimSpace(engineName)) {
	case "llama":
		cfg = DefaultLlamaConfig()
	case "audio-cpp":
		cfg = DefaultAudioCppConfig()
	case "onnxruntime":
		cfg = DefaultONNXRuntimeConfig()
	case "sherpa-onnx":
		cfg = DefaultSherpaONNXConfig()
	case "mlx":
		cfg = EngineConfig{Kind: EngineMLX, Version: MLXPackageVersion}
	default:
		return EngineConfig{}, fmt.Errorf("engine binary dependency is not admitted for %q", engineName)
	}
	if version != "" {
		cfg.Version = version
	}
	return cfg, nil
}

func parseEngineKind(name string) (EngineKind, error) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "llama":
		return EngineLlama, nil
	case "managed-image-backend":
		return engineManagedImageBackend, nil
	case "speech":
		return EngineSpeech, nil
	case "sidecar":
		return EngineKind("sidecar"), nil
	default:
		return "", fmt.Errorf("unknown engine kind: %q", name)
	}
}

func publicEngineName(kind EngineKind) string {
	switch kind {
	case EngineLlama:
		return "llama"
	case engineManagedImageBackend:
		return "managed-image-backend"
	case EngineSpeech:
		return "speech"
	case EngineAudioCPP:
		return "audio-cpp"
	case EngineONNXRuntime:
		return "onnxruntime"
	case EngineSherpaONNX:
		return "sherpa-onnx"
	case EngineKind("sidecar"):
		return "sidecar"
	default:
		return string(kind)
	}
}

func (a *ServiceAdapter) EnsureMediaCodecDependency(ctx context.Context) (MediaCodecDependencyStatus, error) {
	return a.mgr.EnsureMediaCodecDependency(ctx)
}
func (a *ServiceAdapter) ResolveMediaCodecDependency(ctx context.Context) (string, string, error) {
	return a.mgr.ResolveMediaCodecDependency(ctx)
}
