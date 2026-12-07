package engine

import (
	"context"
	"strconv"
	"strings"
	"time"
)

const defaultLlamaVersion = "b12823"

// EngineKind identifies a supported local AI engine.
type EngineKind string

const (
	EngineLlama       EngineKind = "llama"
	EngineSpeech      EngineKind = "speech"
	EngineAudioCPP    EngineKind = "audio-cpp"
	EngineONNXRuntime EngineKind = "onnxruntime"
	EngineSherpaONNX  EngineKind = "sherpa-onnx"

	engineManagedImageBackend EngineKind = "managed-image-backend"
)

// EngineStatus represents the lifecycle state of a supervised engine.
type EngineStatus string

const (
	StatusStopped   EngineStatus = "stopped"
	StatusStarting  EngineStatus = "starting"
	StatusHealthy   EngineStatus = "healthy"
	StatusUnhealthy EngineStatus = "unhealthy"
)

// EngineHealthMode controls how a supervised process is probed.
type EngineHealthMode string

const (
	HealthModeHTTP EngineHealthMode = "http"
	HealthModeTCP  EngineHealthMode = "tcp"
)

// SpeechDriver identifies the exact runtime-native Driver whose preflight
// defines readiness for a capability-scoped speech ExecutionHost.
type SpeechDriver string

const (
	SpeechDriverQwen3TTS             SpeechDriver = "qwen3_tts"
	SpeechDriverQwen3ASR             SpeechDriver = "qwen3_asr"
	SpeechDriverQwen3ASRTransformers SpeechDriver = "qwen3_asr_transformers"
	SpeechDriverFasterWhisper        SpeechDriver = "faster_whisper"
	SpeechDriverDemucs               SpeechDriver = "demucs"
	SpeechDriverVoxCPM               SpeechDriver = "voxcpm"
)

// ManagedImageBackendMode selects how the runtime-owned managed image backend is supplied.
type ManagedImageBackendMode string

const (
	ManagedImageBackendDisabled ManagedImageBackendMode = "disabled"
	ManagedImageBackendOfficial ManagedImageBackendMode = "official"
	ManagedImageBackendCustom   ManagedImageBackendMode = "custom"
)

// ManagedImageBackendConfig holds the daemon-managed runtime-owned image
// backend process configuration used by native-binary image workflows.
type ManagedImageBackendConfig struct {
	Mode        ManagedImageBackendMode
	BackendName string
	// PackageSource is a runtime-private selector for the managed backend
	// package source. Empty means use the canonical supported source for the
	// current host tuple.
	PackageSource string
	Address       string
	Command       string
	Args          []string
	Env           map[string]string
	WorkingDir    string

	StartupTimeout  time.Duration
	HealthInterval  time.Duration
	ShutdownTimeout time.Duration

	DownloadProgress func(bytesReceived, bytesTotal int64)
}

type ManagedImageBackendDependencyStatus struct {
	BackendName            string
	PackageSource          string
	PackageFormat          string
	LaunchMode             string
	ReleaseTag             string
	SourceCommit           string
	ArchiveURL             string
	ArchiveSHA256          string
	CanonicalRoot          string
	VerifiedArtifacts      []string
	SupportedModelFamilies []string
	Detail                 string
}

type EngineBinaryDependencyStatus struct {
	PackageFileSHA256 map[string]string
	Engine            string
	Version           string
	BinaryPath        string
	BinarySizeBytes   int64
	SHA256            string
	Platform          string
	AssetName         string
	AcceleratorPlane  string
	Detail            string
}

// CheckSyncNextAction is the closed, Runtime-owned Check & Sync next-action
// vocabulary. Rerun is an executable owner action; offline model conversion
// names out-of-product maintenance for a restricted model domain and is never
// a command. Consumers render only these values and reject any other.
type CheckSyncNextAction string

const (
	CheckSyncNextActionRerunCheckSync              CheckSyncNextAction = "rerun_check_sync"
	CheckSyncNextActionLocalModelOfflineConversion CheckSyncNextAction = "run_local_model_offline_conversion"
)

// CheckSyncNextActions returns every next action Runtime may project.
func CheckSyncNextActions() []CheckSyncNextAction {
	return []CheckSyncNextAction{CheckSyncNextActionRerunCheckSync, CheckSyncNextActionLocalModelOfflineConversion}
}

type ManagedEnvironmentCheckResult struct {
	// InstallationMaterialOnly describes shared input observed by a fixed service.
	// It cannot revalidate a selection for private execution.
	InstallationMaterialOnly bool
	Kind                     string
	Reference                string
	Locator                  string
	Status                   string
	Change                   string
	Reason                   string
	NextAction               CheckSyncNextAction
	// Ephemeral owner verification, consumed in-process by selected-source
	// reconciliation; these are not a second persisted custody store.
	// EngineSHA256 identifies the verified material by its registered llama
	// executable digest or its recorded audio.cpp source archive digest.
	EngineSHA256  string
	MediaCodec    *MediaCodecDependencyStatus
	ESpeakNG      *ESpeakNGDependencyStatus
	ImageBackend  *ManagedImageBackendDependencyStatus
	PythonProfile *PythonDependencyProfileManifest
}

type UVToolDependencyStatus struct {
	Version          string
	ExecutablePath   string
	SourceRoot       string
	ArchiveURL       string
	ArchiveSHA256    string
	ArchiveAssetName string
	Platform         string
	Detail           string
}

type PythonRuntimeDependencyStatus struct {
	PythonVersion   string
	InterpreterPath string
	RuntimeRoot     string
	UVExecutable    string
	Detail          string
}

func (c ManagedImageBackendConfig) Enabled() bool {
	return c.Mode != "" && c.Mode != ManagedImageBackendDisabled
}

func cloneManagedImageBackendConfig(input *ManagedImageBackendConfig) *ManagedImageBackendConfig {
	if input == nil {
		return nil
	}
	cloned := &ManagedImageBackendConfig{
		Mode:             input.Mode,
		BackendName:      input.BackendName,
		PackageSource:    input.PackageSource,
		Address:          input.Address,
		Command:          input.Command,
		Args:             append([]string(nil), input.Args...),
		WorkingDir:       input.WorkingDir,
		StartupTimeout:   input.StartupTimeout,
		HealthInterval:   input.HealthInterval,
		ShutdownTimeout:  input.ShutdownTimeout,
		DownloadProgress: input.DownloadProgress,
	}
	if len(input.Env) > 0 {
		cloned.Env = make(map[string]string, len(input.Env))
		for key, value := range input.Env {
			cloned.Env[key] = value
		}
	}
	return cloned
}

// EngineConfig holds the configuration for a single engine instance.
type EngineConfig struct {
	validateExecutionState func() error
	Kind                   EngineKind
	Port                   int
	Version                string

	// ExecutionHostIdentity is a Runtime-private lifecycle equality proof for
	// capability Hosts whose resident process is bound to an immutable
	// dependency profile. It is never accepted from a product request or
	// projected through the public Runtime protocol.
	ExecutionHostIdentity string

	// SupervisedRoot is the slot-private state directory (or data-plane
	// `environments` fallback in isolated tests) under which the Supervisor
	// tracks its supervised.pid and .meta.json files. Stamped by Manager before
	// constructing Supervisor; never a home-directory fallback.
	// (K-CFG-018, K-LENG-004)
	SupervisedRoot string

	// Address overrides the default 127.0.0.1:<port> endpoint. It is primarily
	// used for daemon-managed auxiliary services that expose a raw TCP socket.
	Address string

	// HealthMode selects the health probe type. Defaults to HTTP.
	HealthMode EngineHealthMode

	// BinaryPath overrides automatic binary resolution.
	BinaryPath string

	// CommandArgs are used by generic supervised processes that do not have a
	// dedicated command builder.
	CommandArgs []string

	// CommandEnv extends the child process environment.
	CommandEnv map[string]string

	// WorkingDir overrides the child process working directory.
	WorkingDir string

	// ModelsPath is the Runtime-verified speech model directory.
	ModelsPath string

	// SpeechHostPackageSetRoot is the Runtime-verified package-set root that
	// owns the private speech server for this exact capability Host.
	SpeechHostPackageSetRoot string
	// SpeechHostAcceleratorPlane is the host-derived accelerator plane verified
	// with SpeechHostPackageSetRoot. It is Runtime-internal composition input,
	// never a user-selectable accelerator override.
	SpeechHostAcceleratorPlane string
	// SpeechRequiredDriver is copied from the already-selected capability Driver.
	// Supervisor readiness must not infer it from package-set path equality.
	SpeechRequiredDriver SpeechDriver

	// SpeechAdmissionToken is a Runtime-private, per-process registration secret.
	// It is generated in-process for each supervised speech Host lifecycle and is
	// never accepted from or projected onto a product configuration surface.
	SpeechAdmissionToken string

	// SpeechQwen3TTSPackageSetRoot is the Runtime-verified qwen3_tts Python
	// package-set root used to derive the supervised speech TTS driver command.
	SpeechQwen3TTSPackageSetRoot string

	// SpeechQwen3ASRPackageSetRoot is the Runtime-verified qwen3_asr Python
	// package-set root used to derive the supervised speech ASR driver command.
	SpeechQwen3ASRPackageSetRoot string

	// SpeechQwen3ASRTransformersPackageSetRoot is the Runtime-verified
	// Transformers-native Qwen3-ASR package-set root. It is intentionally
	// separate from the package-native qwen_asr root.
	SpeechQwen3ASRTransformersPackageSetRoot string
	SpeechFasterWhisperPackageSetRoot        string
	SpeechDemucsPackageSetRoot               string

	// SpeechVoxCPMPackageSetRoot is the Runtime-verified VoxCPM package-set
	// root. SpeechVoxCPMBackend is the host-derived private backend fixed by
	// that profile and never accepted from a product request.
	SpeechVoxCPMPackageSetRoot string
	SpeechVoxCPMBackend        string

	// SpeechDriverWorkRoot is a Runtime-owned state-plane directory used only
	// for bounded request/response exchange with supervised speech drivers.
	// It must never be derived from process TEMP/HOME or the model payload root.
	SpeechDriverWorkRoot string

	// ManagedImageBackend configures the daemon-managed runtime-owned image backend.
	ManagedImageBackend *ManagedImageBackendConfig

	// HealthPath is the HTTP path used for health probing.
	HealthPath string

	// HealthResponse is the optional expected body substring for HTTP health checks.
	HealthResponse string

	// StartupTimeout is the maximum time to wait for the engine to become healthy.
	StartupTimeout time.Duration

	// HealthInterval is the interval between health probes once running.
	HealthInterval time.Duration

	// MaxRestarts is the maximum number of consecutive restart attempts before
	// marking the engine as permanently unhealthy.
	MaxRestarts int

	// RestartBaseDelay is the base delay between restart attempts (with jitter).
	RestartBaseDelay time.Duration

	// ShutdownTimeout is the maximum time to wait for graceful SIGTERM shutdown
	// before sending SIGKILL.
	ShutdownTimeout time.Duration

	// ForceTerminationTimeout bounds confirmed process-tree exit after SIGKILL.
	// Zero uses the supervisor's normal termination window.
	ForceTerminationTimeout time.Duration

	// PreSpawnValidated records that the caller validated captured model content
	// immediately before calling StartEngine for this launch. Runtime-private.
	PreSpawnValidated bool

	// PreRestartValidate is an optional Runtime-private hook executed by
	// Supervisor immediately before auto-restarting a crashed process. If it
	// returns an error, Supervisor does not spawn a replacement process.
	PreRestartValidate func(context.Context) error
}

// DefaultLlamaConfig returns the default configuration for the llama engine.
//
// Version gate (b12823):
//   - Supports: --ctx-size, --cache-type-k/v, --flash-attn (on/off/auto),
//     --mmproj, --n-gpu-layers.
//   - Includes LLM_ARCH_GEMMA4 and Gemma 4 vision projector support.
//   - Includes the LFM3 family and template-owned reasoning effort controls.
//   - Upstream Gemma 4 E2B/E4B audio support does not widen the Nimi Driver's
//     admitted image/text inputs or its exact projector bindings.
func DefaultLlamaConfig() EngineConfig {
	return EngineConfig{
		Kind:       EngineLlama,
		Port:       1234,
		Version:    defaultLlamaVersion,
		HealthMode: HealthModeHTTP,
		// Model listing requires the Runtime-owned inference credential. The
		// dedicated health route stays available during authenticated startup.
		HealthPath:       "/health",
		StartupTimeout:   120 * time.Second,
		HealthInterval:   30 * time.Second,
		MaxRestarts:      5,
		RestartBaseDelay: 2 * time.Second,
		ShutdownTimeout:  10 * time.Second,
	}
}

// DefaultAudioCppConfig identifies the exact Runtime-materialized official
// audio.cpp CLI package. It is a per-Job process substrate, not a supervised
// resident service.
func DefaultAudioCppConfig() EngineConfig {
	return EngineConfig{
		Kind:            EngineAudioCPP,
		Version:         AudioCppPackageVersion,
		ShutdownTimeout: 10 * time.Second,
	}
}

// DefaultONNXRuntimeConfig identifies the Runtime-materialized official ONNX
// Runtime CPU native library package loaded by private supervised ORT workers.
func DefaultONNXRuntimeConfig() EngineConfig {
	return EngineConfig{
		Kind:            EngineONNXRuntime,
		Version:         ONNXRuntimePackageVersion,
		ShutdownTimeout: 10 * time.Second,
	}
}

// DefaultSherpaONNXConfig identifies the Runtime-private supervised Sherpa-ONNX
// native library package (with its isolated paired ONNX Runtime shared library).
func DefaultSherpaONNXConfig() EngineConfig {
	return EngineConfig{
		Kind:            EngineSherpaONNX,
		Version:         SherpaPackageVersion,
		ShutdownTimeout: 10 * time.Second,
	}
}

// DefaultSpeechConfig returns the default configuration for the managed
// speech/voice workflow engine.
func DefaultSpeechConfig() EngineConfig {
	return EngineConfig{
		Kind:             EngineSpeech,
		Port:             8330,
		Version:          "0.1.0",
		HealthMode:       HealthModeHTTP,
		HealthPath:       "/healthz",
		HealthResponse:   "\"ready\": true",
		StartupTimeout:   300 * time.Second,
		HealthInterval:   30 * time.Second,
		MaxRestarts:      5,
		RestartBaseDelay: 2 * time.Second,
		ShutdownTimeout:  10 * time.Second,
	}
}

// Endpoint returns the HTTP base URL for the engine.
func (c EngineConfig) Endpoint() string {
	if trimmed := strings.TrimSpace(c.Address); trimmed != "" {
		if c.HealthMode == HealthModeTCP {
			return trimmed
		}
		if containsScheme(trimmed) {
			return trimmed
		}
		return "http://" + trimmed
	}
	return "http://127.0.0.1:" + strconv.Itoa(c.Port)
}

func containsScheme(value string) bool {
	for i := 0; i+2 < len(value); i++ {
		if value[i] == ':' && value[i+1] == '/' && value[i+2] == '/' {
			return true
		}
	}
	return false
}
