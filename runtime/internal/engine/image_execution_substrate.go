package engine

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/png"
	"log/slog"
	"math"
	"net"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/managedimagebackend"
)

type managerImageInvocationSubstrate struct {
	manager *Manager
	logger  *slog.Logger
	config  ImageExecutionHostConfig

	mu          sync.RWMutex
	workerToken string
	currentKey  string
	address     string
}

func newManagerImageInvocationSubstrate(manager *Manager, logger *slog.Logger, config ImageExecutionHostConfig) *managerImageInvocationSubstrate {
	if logger == nil {
		logger = slog.Default()
	}
	return &managerImageInvocationSubstrate{manager: manager, logger: logger, config: config}
}

func (s *managerImageInvocationSubstrate) Ensure(
	ctx context.Context,
	plan *capabilitydriver.ImageInvocationPlan,
	validateContent func() error,
	progress localexecution.ImageProgressFunc,
) (bool, error) {
	if s == nil || s.manager == nil {
		return false, fmt.Errorf("image execution manager is unavailable")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	key := strings.TrimSpace(plan.ProcessKey())
	if key == "" {
		return false, fmt.Errorf("image invocation process key is required")
	}
	s.mu.RLock()
	currentKey := s.currentKey
	s.mu.RUnlock()
	if key == currentKey && s.Healthy() {
		if validateContent != nil {
			if err := validateContent(); err != nil {
				return false, err
			}
		}
		if progress != nil {
			progress(localexecution.ImageExecutionProgress{
				Stage:         localexecution.ImageExecutionStageReused,
				ArtifactCount: int32(plan.ImageCount()),
			})
		}
		return true, nil
	}

	if err := s.stopProcess(); err != nil {
		return false, fmt.Errorf("stop prior image substrate: %w", err)
	}
	if progress != nil {
		progress(localexecution.ImageExecutionProgress{
			Stage:         localexecution.ImageExecutionStageLoading,
			ArtifactCount: int32(plan.ImageCount()),
		})
	}
	// This is the replacement boundary: no prior process can retain the old
	// plan, and captured bytes are re-hashed immediately before a new substrate
	// is allowed to receive their paths.
	if validateContent != nil {
		if err := validateContent(); err != nil {
			return false, err
		}
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}

	address, err := reserveImageExecutionAddress()
	if err != nil {
		return false, err
	}
	engineConfig, err := s.manager.resolveInstalledImageExecutionEngineConfig(address, s.config)
	if err != nil {
		return false, err
	}
	// Supervisor.Start bounds startup with this context and owns the resident lifetime.
	token := bindManagedImageWorker(&engineConfig)
	if err := s.manager.StartEngine(ctx, engineConfig); err != nil {
		return false, fmt.Errorf("start image substrate: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if !s.Healthy() {
		return false, fmt.Errorf("image substrate did not become healthy")
	}

	loadRequest, err := imageLoadRequest(address, plan)
	if err != nil {
		return false, err
	}
	ctx = managedimagebackend.WorkerContext(ctx, token)

	if _, err := managedimagebackend.LoadModel(ctx, loadRequest); err != nil {
		processHealthy := s.Healthy()
		if !processHealthy && ctx.Err() == nil {
			return false, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("image substrate exited while loading model: %w", err))
		}
		return false, plan.TranslateFailure(capabilitydriver.ImageBackendFailureLoad, err)
	}
	s.mu.Lock()
	s.workerToken = token
	s.currentKey = key
	s.address = address
	s.mu.Unlock()
	if progress != nil {
		progress(localexecution.ImageExecutionProgress{
			Stage:         localexecution.ImageExecutionStageReady,
			ArtifactCount: int32(plan.ImageCount()),
		})
	}
	return false, nil
}

func (s *managerImageInvocationSubstrate) GenerateImage(
	ctx context.Context,
	plan *capabilitydriver.ImageInvocationPlan,
	index int32,
	resolvedSeed int64,
	progress localexecution.ImageProgressFunc,
) (localexecution.ImageArtifact, error) {
	if s == nil || s.manager == nil || !s.Healthy() {
		return localexecution.ImageArtifact{}, fmt.Errorf("image substrate is unavailable")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.RLock()
	address := s.address
	currentKey := s.currentKey
	token := s.workerToken
	s.mu.RUnlock()
	if strings.TrimSpace(address) == "" || currentKey != plan.ProcessKey() {
		return localexecution.ImageArtifact{}, fmt.Errorf("image substrate does not hold the captured plan")
	}

	request, err := imageGenerateRequest(address, plan, resolvedSeed)
	if err != nil {
		return localexecution.ImageArtifact{}, err
	}

	constraints, ok := plan.ResultConstraints().(capabilitydriver.StableDiffusionCPPResultConstraints)
	if !ok {
		return localexecution.ImageArtifact{}, fmt.Errorf("image result constraints are unavailable")
	}
	width, height := constraints.Width(), constraints.Height()
	startedAt := time.Now()

	var translatedProgressErr error
	request.OnProgress = func(backendProgress managedimagebackend.ImageGenerateProgress) error {
		translated, translateErr := plan.TranslateProgress(capabilitydriver.ImageBackendProgressObservation{
			CurrentStep: backendProgress.CurrentStep, TotalSteps: backendProgress.TotalSteps, ProgressPercent: backendProgress.ProgressPercent,
		})
		if translateErr != nil {
			translatedProgressErr = plan.TranslateFailure(capabilitydriver.ImageBackendFailureProgress, translateErr)
			return translatedProgressErr
		}
		if progress != nil {
			progress(localexecution.ImageExecutionProgress{
				Stage: localexecution.ImageExecutionStageGenerating, ArtifactIndex: index, ArtifactCount: int32(plan.ImageCount()),
				CurrentStep: translated.CurrentStep, TotalSteps: translated.TotalSteps, ProgressPercent: translated.ProgressPercent,
			})
		}
		return nil
	}
	ctx = managedimagebackend.WorkerContext(ctx, token)

	generated, err := managedimagebackend.GenerateImage(ctx, request)
	computeMS := time.Since(startedAt).Milliseconds()
	if err != nil {
		if translatedProgressErr != nil {
			return localexecution.ImageArtifact{}, translatedProgressErr
		}
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureGenerate, err)
	}
	payload := generated.Payload

	if err != nil {
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureResult, fmt.Errorf("read generated image artifact: %w", err))
	}
	if len(payload) == 0 {
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureResult, fmt.Errorf("generated image artifact is empty"))
	}
	decoded, format, decodeErr := image.Decode(bytes.NewReader(payload))
	if decodeErr != nil {
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureResult, fmt.Errorf("decode generated PNG artifact: %w", decodeErr))
	}
	if format != "png" {
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureResult, fmt.Errorf("generated image artifact format %q is not PNG", format))
	}
	if decoded.Bounds().Dx() != width || decoded.Bounds().Dy() != height {
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureResult, fmt.Errorf(
			"generated image dimensions %dx%d do not match captured plan %dx%d",
			decoded.Bounds().Dx(), decoded.Bounds().Dy(), width, height,
		))
	}
	translated, err := plan.TranslateArtifact(capabilitydriver.ImageBackendArtifactObservation{
		Index: index, Seed: resolvedSeed, Payload: payload, Format: format, Width: decoded.Bounds().Dx(), Height: decoded.Bounds().Dy(),
	})
	if err != nil {
		return localexecution.ImageArtifact{}, plan.TranslateFailure(capabilitydriver.ImageBackendFailureResult, err)
	}
	return localexecution.ImageArtifact{Index: translated.Index, Seed: translated.Seed, Bytes: translated.Payload, MediaType: translated.MediaType, ComputeMS: computeMS}, nil
}

func (s *managerImageInvocationSubstrate) Healthy() bool {
	if s == nil || s.manager == nil {
		return false
	}
	info, err := s.manager.EngineStatus(engineImageExecutionHost)
	return err == nil && info.Status == StatusHealthy && info.PID > 0 && supervisorProcessAlive(info.PID)
}

func (s *managerImageInvocationSubstrate) FailureDiagnostic() string {
	if s == nil || s.manager == nil {
		return ""
	}
	info, err := s.manager.EngineStatus(engineImageExecutionHost)
	if err != nil {
		return ""
	}
	return info.Detail
}

func (s *managerImageInvocationSubstrate) ValidateDependencySources(sources []capabilitydriver.InvocationExactDependencySource) error {
	if s == nil || s.manager == nil {
		return fmt.Errorf("image execution manager is unavailable")
	}
	return s.manager.validateManagedImageDependencySources(sources, s.config.PackageSource)
}

func (m *Manager) validateManagedImageDependencySources(sources []capabilitydriver.InvocationExactDependencySource, packageSource string) error {
	native, ok := exactInvocationDependencySource(sources, "native-engine-package.stablediffusion-ggml", "stable-diffusion.cpp.package")
	if !ok {
		return fmt.Errorf("captured stable-diffusion.cpp package source is missing")
	}
	m.mu.RLock()
	backendsPath := strings.TrimSpace(m.managedImageBackendsPath)
	sharedDependenciesPath := strings.TrimSpace(m.sharedAcceleratorDependenciesPath)
	m.mu.RUnlock()
	resolved, err := resolveInstalledManagedImageBackendConfig(backendsPath, sharedDependenciesPath, &ManagedImageBackendConfig{
		Mode: ManagedImageBackendOfficial, BackendName: "stablediffusion-ggml", PackageSource: strings.TrimSpace(packageSource), Address: "127.0.0.1:1",
	})
	if err != nil {
		return fmt.Errorf("validate captured stable-diffusion.cpp package source: %w", err)
	}
	spec, ok := resolveManagedImageBackendPackageSpecForCurrentHostWithSource("stablediffusion-ggml", packageSource)
	if !ok {
		return fmt.Errorf("captured stable-diffusion.cpp package source has no current exact package contract")
	}
	status := managedImageBackendDependencyStatusFromConfig(resolved, spec)
	if !sameCleanPath(native.CanonicalRoot, status.CanonicalRoot) || strings.TrimSpace(native.Version) != strings.TrimSpace(status.ReleaseTag) ||
		!strings.EqualFold(strings.TrimSpace(native.Hashes["archive_sha256"]), strings.TrimSpace(status.ArchiveSHA256)) ||
		!sameInvocationArtifactSet(native.VerifiedArtifacts, status.VerifiedArtifacts) {
		return fmt.Errorf("captured stable-diffusion.cpp package source no longer matches installed package state")
	}
	if strings.EqualFold(strings.TrimSpace(native.ConsumerScope), "stable-diffusion.cpp.cuda") {
		cuda, ok := exactInvocationDependencySource(sources, "accelerator.cuda.runtime", NVIDIACUDAUserSpaceRuntimeDependencyID)
		if !ok {
			return fmt.Errorf("captured stable-diffusion.cpp CUDA dependency source is missing")
		}
		cudaStatus := m.ResolveSharedAcceleratorDependency(NVIDIACUDAUserSpaceRuntimeDependencyID, native.ConsumerScope)
		if cudaStatus.State != SharedAcceleratorDependencyReadySystem && cudaStatus.State != SharedAcceleratorDependencyReadyManaged ||
			!sameCleanPath(cuda.CanonicalRoot, cudaStatus.CanonicalRoot) || strings.TrimSpace(cuda.Version) != strings.TrimSpace(cudaStatus.Version) {
			return fmt.Errorf("captured stable-diffusion.cpp CUDA dependency source no longer matches Runtime dependency state")
		}
	}
	return nil
}

func sameInvocationArtifactSet(left, right []string) bool {
	normalize := func(values []string) []string {
		result := make([]string, 0, len(values))
		for _, value := range values {
			result = append(result, strings.ToLower(filepath.Clean(strings.TrimSpace(value))))
		}
		sort.Strings(result)
		return result
	}
	return slices.Equal(normalize(left), normalize(right))
}

func (s *managerImageInvocationSubstrate) Stop() error {
	if s == nil {
		return nil
	}
	return s.stopProcess()
}

func (s *managerImageInvocationSubstrate) stopProcess() error {
	if s == nil || s.manager == nil {
		return nil
	}
	s.mu.Lock()
	s.workerToken = ""
	s.currentKey = ""
	s.address = ""
	s.mu.Unlock()
	err := s.manager.StopEngine(engineImageExecutionHost)
	if errors.Is(err, ErrEngineNotRunning) {
		return nil
	}
	return err
}

func (m *Manager) resolveInstalledImageExecutionEngineConfig(address string, config ImageExecutionHostConfig) (EngineConfig, error) {
	if m == nil {
		return EngineConfig{}, fmt.Errorf("image execution manager is unavailable")
	}
	m.mu.RLock()
	backendsPath := strings.TrimSpace(m.managedImageBackendsPath)
	sharedDependenciesPath := strings.TrimSpace(m.sharedAcceleratorDependenciesPath)
	m.mu.RUnlock()
	resolved, err := resolveInstalledManagedImageBackendConfig(backendsPath, sharedDependenciesPath, &ManagedImageBackendConfig{
		Mode:            ManagedImageBackendOfficial,
		BackendName:     "stablediffusion-ggml",
		PackageSource:   strings.TrimSpace(config.PackageSource),
		Address:         address,
		StartupTimeout:  config.StartupTimeout,
		ShutdownTimeout: config.ShutdownTimeout,
	})
	if err != nil {
		return EngineConfig{}, err
	}
	engineConfig, err := managedImageBackendEngineConfig(resolved)
	if err != nil {
		return EngineConfig{}, err
	}
	engineConfig.Kind = engineImageExecutionHost
	engineConfig.MaxRestarts = 1
	return engineConfig, nil
}

func reserveImageExecutionAddress() (string, error) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", fmt.Errorf("reserve image substrate loopback address: %w", err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		return "", fmt.Errorf("release image substrate loopback address: %w", err)
	}
	return address, nil
}

func imageLoadRequest(address string, plan *capabilitydriver.ImageInvocationPlan) (managedimagebackend.LoadModelRequest, error) {
	if plan == nil {
		return managedimagebackend.LoadModelRequest{}, fmt.Errorf("image invocation plan is required")
	}
	load, ok := plan.LoadPlan().(capabilitydriver.StableDiffusionCPPLoadPlan)
	if !ok {
		return managedimagebackend.LoadModelRequest{}, fmt.Errorf("image load plan variant is unsupported")
	}
	main := load.Main()
	request := managedimagebackend.LoadModelRequest{
		BackendAddress: address,
		ModelsRoot:     imageInvocationModelsRoot(main.AbsolutePath()),
		ModelPath:      main.AbsolutePath(),
		Threads:        int32(load.Threads()),
	}

	request.DiffusionFA = load.DiffusionFlashAttention()
	request.OffloadToCPU = load.OffloadParamsToCPU()
	request.FlowShift = float32(load.FlowShift())
	request.QwenImageZeroCondT = load.QwenImageZeroCondT()
	request.Checkpoint = load.Checkpoint()
	if load.Checkpoint() {
		if controlNet, present := load.ControlNet(); present {
			request.Components = []managedimagebackend.ComponentBinding{{OccurrenceID: "control-net", Role: "controlnet", ComponentKind: "auxiliary", EngineSlot: "control_net_path", Path: controlNet.AbsolutePath(), Required: true}}
		}
		return request, nil
	}
	request.Components = []managedimagebackend.ComponentBinding{
		{
			OccurrenceID:  "text-encoder",
			Order:         0,
			Role:          "text_encoder",
			ComponentKind: "auxiliary",
			EngineSlot:    "llm_path",
			Path:          load.TextEncoder().AbsolutePath(),
			Required:      true,
		},
		{
			OccurrenceID:  "vae",
			Order:         0,
			Role:          "vae",
			ComponentKind: "vae",
			EngineSlot:    "vae_path",
			Path:          load.VAE().AbsolutePath(),
			Required:      true,
		},
	}
	if clip, exists := load.CLIPL(); exists {
		request.Components[0].EngineSlot = "t5xxl_path"
		request.Components = append(request.Components, managedimagebackend.ComponentBinding{
			OccurrenceID: "clip-l", Order: 1, Role: "text_encoder", ComponentKind: "auxiliary",
			EngineSlot: "clip_l_path", Path: clip.AbsolutePath(), Required: true,
		})
	}
	if uncond, exists := load.UncondDiffusion(); exists {
		request.Components = append(request.Components, managedimagebackend.ComponentBinding{
			OccurrenceID:  "uncond-diffusion",
			Order:         0,
			Role:          "uncond_diffusion_model",
			ComponentKind: "image",
			EngineSlot:    "uncond_diffusion_model",
			Path:          uncond.AbsolutePath(),
			Required:      true,
		})
	}
	return request, nil
}

func imageGenerateRequest(address string, plan *capabilitydriver.ImageInvocationPlan, resolvedSeed int64) (managedimagebackend.ImageRequest, error) {
	requestPlan := plan.RequestPlan()
	if requestPlan == nil || resolvedSeed < 0 || resolvedSeed > math.MaxInt32 {
		return managedimagebackend.ImageRequest{}, fmt.Errorf("image request plan is invalid")
	}
	load, ok := plan.LoadPlan().(capabilitydriver.StableDiffusionCPPLoadPlan)
	if !ok {
		return managedimagebackend.ImageRequest{}, fmt.Errorf("image load plan variant is unsupported")
	}
	request := managedimagebackend.ImageRequest{
		BackendAddress: address,
		ModelsRoot:     imageInvocationModelsRoot(load.Main().AbsolutePath()), ModelPath: load.Main().AbsolutePath(),
		CFGScale: float32(requestPlan.CFGScale()), Sampler: requestPlan.Sampler(), Scheduler: requestPlan.Scheduler(),
		Width: int32(requestPlan.Width()), Height: int32(requestPlan.Height()), Step: int32(requestPlan.Steps()), Seed: int32(resolvedSeed),
		PositivePrompt: requestPlan.Prompt(), NegativePrompt: requestPlan.NegativePrompt(),
	}
	copyResolvedInputBytes := func(inputs []capabilitydriver.ImageResolvedInput, label string) ([][]byte, error) {
		if len(inputs) == 0 {
			return nil, nil
		}
		out := make([][]byte, 0, len(inputs))
		for index, item := range inputs {
			if item.SourceIdentity == "" || item.SourceIdentity != strings.TrimSpace(item.SourceIdentity) || len(item.ImageBytes) == 0 {
				return nil, fmt.Errorf("image %s[%d] is incomplete", label, index)
			}
			out = append(out, append([]byte(nil), item.ImageBytes...))
		}
		return out, nil
	}
	attachResolvedInputs := func(rp capabilitydriver.ImageRequestPlan) error {
		refs, err := copyResolvedInputBytes(rp.ReferenceImages(), "reference")
		if err != nil {
			return err
		}
		request.ReferenceImages = refs
		if initImg, hasInit := rp.InitImage(); hasInit {
			if initImg.SourceIdentity == "" || initImg.SourceIdentity != strings.TrimSpace(initImg.SourceIdentity) || len(initImg.ImageBytes) == 0 {
				return fmt.Errorf("image init_image is incomplete")
			}
			request.InitImage = append([]byte(nil), initImg.ImageBytes...)
		}
		if maskImg, hasMask := rp.MaskImage(); hasMask {
			if maskImg.SourceIdentity == "" || maskImg.SourceIdentity != strings.TrimSpace(maskImg.SourceIdentity) || len(maskImg.ImageBytes) == 0 {
				return fmt.Errorf("image mask_image is incomplete")
			}
			request.MaskImage = append([]byte(nil), maskImg.ImageBytes...)
		}
		planControls := rp.ControlImages()
		controls, err := copyResolvedInputBytes(planControls, "control")
		if err != nil {
			return err
		}
		if len(controls) > 0 {
			request.ControlImages = controls
			if planControls[0].ControlType != "" {
				request.ControlType = planControls[0].ControlType
			}
			if planControls[0].ControlStrength != nil {
				request.ControlStrength = float32(*planControls[0].ControlStrength)
			}
		}
		if strength, hasStrength := rp.Strength(); hasStrength {
			value := float32(strength)
			request.Strength = &value
		}
		return nil
	}

	switch typed := requestPlan.(type) {
	case capabilitydriver.StableDiffusionCPPTextToImageRequestPlan:
		request.Mode = managedimagebackend.ImageRequestModeTextToImage
	case capabilitydriver.StableDiffusionCPPInstructionEditRequestPlan:
		if err := attachResolvedInputs(typed); err != nil {
			return managedimagebackend.ImageRequest{}, err
		}
		switch {
		case len(request.ReferenceImages) > 0:
			request.Mode = managedimagebackend.ImageRequestModeInstructionEdit
		case len(request.InitImage) > 0:
			request.Mode = managedimagebackend.ImageRequestModeImageToImage
		default:
			return managedimagebackend.ImageRequest{}, fmt.Errorf("image instruction-edit requires at least one reference or init image")
		}
	case capabilitydriver.StableDiffusionCPPControlRequestPlan:
		if err := attachResolvedInputs(typed); err != nil {
			return managedimagebackend.ImageRequest{}, err
		}
		if len(request.ControlImages) == 0 {
			return managedimagebackend.ImageRequest{}, fmt.Errorf("image control request requires at least one control image")
		}
		request.Mode = managedimagebackend.ImageRequestModeControl
		request.ControlType = typed.ControlType()
		request.ControlStrength = float32(typed.ControlStrength())
	default:
		return managedimagebackend.ImageRequest{}, fmt.Errorf("image request plan variant is unsupported")
	}
	return request, nil
}

func imageInvocationModelsRoot(mainModelPath string) string {
	volume := filepath.VolumeName(mainModelPath)
	return volume + string(filepath.Separator)
}

func (m *Manager) imageExecutionWorkRoot() string {
	if m == nil {
		return ""
	}
	m.mu.RLock()
	runtimeWorkRoot := strings.TrimSpace(m.runtimeWorkRoot)
	baseDir := strings.TrimSpace(m.baseDir)
	m.mu.RUnlock()
	if runtimeWorkRoot != "" {
		return filepath.Join(runtimeWorkRoot, "image-execution")
	}
	return filepath.Join(baseDir, ".runtime-work", "image-execution")
}

func bindManagedImageWorker(cfg *EngineConfig) string {
	token := managedimagebackend.NewWorkerToken()
	if cfg.CommandEnv == nil {
		cfg.CommandEnv = make(map[string]string)
	}
	cfg.CommandEnv[managedimagebackend.WorkerTokenEnv] = token
	return token
}
