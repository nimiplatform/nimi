package managedimagebackend

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"
)

type fakeBackendDriver struct {
	loads     []loadModelState
	generates []imageGenerateState
	frees     []loadModelState
}

func (f *fakeBackendDriver) LoadModel(state loadModelState) (*LoadModelDiagnostics, error) {
	f.loads = append(f.loads, state)
	return nil, nil
}

func (f *fakeBackendDriver) GenerateImage(_ context.Context, _ loadModelState, req imageGenerateState, onProgress func(imageGenerateProgress) error) (*ImageGenerateResult, error) {
	f.generates = append(f.generates, req)
	if onProgress != nil {
		if err := onProgress(imageGenerateProgress{CurrentStep: 2, TotalSteps: 8, ProgressPercent: 25}); err != nil {
			return nil, err
		}
	}
	return &ImageGenerateResult{Payload: []byte("png")}, nil
}

func (f *fakeBackendDriver) Free(state loadModelState) error {
	f.frees = append(f.frees, state)
	return nil
}

type shutdownTrackingBackendDriver struct {
	fakeBackendDriver
	shutdownCalled chan struct{}
}

func (f *shutdownTrackingBackendDriver) Shutdown() error {
	close(f.shutdownCalled)
	return nil
}

func TestServerServeShutsDownBackendDriverOnContextCancel(t *testing.T) {
	driver := &shutdownTrackingBackendDriver{shutdownCalled: make(chan struct{})}
	server := &Server{driver: driver}
	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)

	go func() {
		errCh <- server.Serve(ctx, "127.0.0.1:0", NewWorkerToken())
	}()
	cancel()

	select {
	case err := <-errCh:
		if err == nil || err != context.Canceled {
			t.Fatalf("Serve error = %v, want context.Canceled", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Serve did not return after context cancellation")
	}
	select {
	case <-driver.shutdownCalled:
	case <-time.After(2 * time.Second):
		t.Fatal("expected backend driver shutdown on server exit")
	}
}

func TestServerLoadGenerateAndFree(t *testing.T) {
	if err := ensureDescriptors(); err != nil {
		t.Fatalf("ensureDescriptors: %v", err)
	}
	driver := &fakeBackendDriver{}
	server := &Server{driver: driver}

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = listener.Close() }()
	grpcServer := grpc.NewServer(grpc.UnknownServiceHandler(server.handleUnknownMethod))
	defer grpcServer.Stop()
	go func() {
		_ = grpcServer.Serve(listener)
	}()

	tempDir := t.TempDir()
	modelDir := filepath.Join(tempDir, "resolved")
	if err := os.MkdirAll(modelDir, 0o755); err != nil {
		t.Fatalf("mkdir model dir: %v", err)
	}
	modelPath := filepath.Join(modelDir, "model.gguf")
	vaePath := filepath.Join(modelDir, "ae.safetensors")
	if err := os.WriteFile(modelPath, []byte("gguf"), 0o600); err != nil {
		t.Fatalf("write model path: %v", err)
	}
	if err := os.WriteFile(vaePath, []byte("vae"), 0o600); err != nil {
		t.Fatalf("write vae path: %v", err)
	}
	destinationPath := filepath.Join(tempDir, "artifact.png")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := LoadModel(ctx, LoadModelRequest{
		BackendAddress: listener.Addr().String(),
		ModelsRoot:     tempDir,
		ModelPath:      modelPath,
		Components: []ComponentBinding{
			{OccurrenceID: "vae", Order: 0, Role: "vae", ComponentKind: "vae", EngineSlot: "vae_path", Path: "resolved/ae.safetensors", Required: true},
		},
		DiffusionFA: true,
	}); err != nil {
		t.Fatalf("LoadModel: %v", err)
	}
	generated, err := GenerateImage(ctx, ImageRequest{
		BackendAddress: listener.Addr().String(),
		Mode:           ImageRequestModeTextToImage,
		PositivePrompt: "orange cat",
		Width:          512,
		Height:         512,
		Step:           8,
	})
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if err := FreeModel(ctx, LoadModelRequest{
		BackendAddress: listener.Addr().String(),
		ModelsRoot:     tempDir,
		ModelPath:      modelPath,
		Components: []ComponentBinding{
			{OccurrenceID: "vae", Role: "vae", ComponentKind: "vae", EngineSlot: "vae_path", Path: "resolved/ae.safetensors", Required: true},
		},
	}); err != nil {
		t.Fatalf("FreeModel: %v", err)
	}

	if len(driver.loads) != 1 {
		t.Fatalf("expected one load, got %d", len(driver.loads))
	}
	if got := driver.loads[0].Options.ComponentsBySlot()["vae_path"]; got != vaePath {
		t.Fatalf("unexpected resolved VAE path: %q", got)
	}
	if len(driver.loads[0].Options.Components) != 1 || driver.loads[0].Options.Components[0].OccurrenceID != "vae" ||
		driver.loads[0].Options.DiffusionFA == nil || !*driver.loads[0].Options.DiffusionFA {
		t.Fatalf("backend lost ordered component metadata: %+v", driver.loads[0].Options.Components)
	}
	if len(driver.generates) != 1 {
		t.Fatalf("expected one generate, got %d", len(driver.generates))
	}
	if len(driver.frees) != 1 {
		t.Fatalf("expected one free, got %d", len(driver.frees))
	}
	if string(generated.Payload) != "png" {
		t.Fatalf("private result bytes: %q", generated.Payload)
	}
	if _, err := os.Stat(destinationPath); !os.IsNotExist(err) {
		t.Fatal("managed backend wrote an unowned artifact file")
	}
}

func TestNativeImageSamplingProgressFiltersNonSamplingStages(t *testing.T) {
	i64 := func(v int64) *int64 { return &v }
	for _, ignored := range []*nativeImageJobProgress{
		nil,
		{Stage: "conditioning", Completed: nil, Total: nil, Unit: ""},
		{Stage: "sampling", Completed: i64(0), Total: i64(6), Unit: "steps"},
		{Stage: "sampling", Completed: i64(1), Total: i64(25), Unit: "steps"},
		{Stage: "sampling", Completed: i64(7), Total: i64(6), Unit: "steps"},
		{Stage: "encoding", Completed: i64(1), Total: i64(1), Unit: "images"},
		{Stage: "decoding", Completed: i64(1), Total: i64(6), Unit: "steps"},
	} {
		if progress, ok := nativeImageSamplingProgress(ignored, 6); ok {
			t.Fatalf("non-sampling or out-of-contract progress was admitted: %+v -> %+v", ignored, progress)
		}
	}
	step1, ok := nativeImageSamplingProgress(&nativeImageJobProgress{Stage: "sampling", Completed: i64(1), Total: i64(6), Unit: "steps"}, 6)
	if !ok || step1 != (imageGenerateProgress{CurrentStep: 1, TotalSteps: 6, ProgressPercent: 16}) {
		t.Fatalf("step 1 progress = %+v ok=%t", step1, ok)
	}
	step6, ok := nativeImageSamplingProgress(&nativeImageJobProgress{Stage: "sampling", Completed: i64(6), Total: i64(6), Unit: "steps"}, 6)
	if !ok || step6 != (imageGenerateProgress{CurrentStep: 6, TotalSteps: 6, ProgressPercent: 100}) {
		t.Fatalf("step 6 progress = %+v ok=%t", step6, ok)
	}
}

func TestParseManagedImageOptionsRejectsUnsupportedKeys(t *testing.T) {
	message := dynamicpb.NewMessage(modelOptionsMessageDescriptor)
	setStringField(message, "ModelPath", t.TempDir())
	setStringField(message, "ModelFile", "model.gguf")
	optionsField := modelOptionsMessageDescriptor.Fields().ByName(protoreflect.Name("Options"))
	message.Mutable(optionsField).List().Append(protoreflect.ValueOfString("unknown_option:value"))
	_, err := decodeLoadModelState(message)
	if err == nil {
		t.Fatal("expected raw managed wrapper option to fail-close")
	}
	if !strings.Contains(err.Error(), "does not accept direct gosd options") {
		t.Fatalf("unexpected parse error: %v", err)
	}
}

func TestStableDiffusionCPPEnvironmentAddsExecutableDirOnDarwin(t *testing.T) {
	originalGOOS := managedImageBackendGOOS
	managedImageBackendGOOS = "darwin"
	t.Cleanup(func() {
		managedImageBackendGOOS = originalGOOS
	})

	env, err := stableDiffusionCPPEnvironment("/tmp/managed-image/sd-cli", []string{
		"FOO=bar",
		"DYLD_LIBRARY_PATH=/opt/lib",
		"DYLD_FALLBACK_LIBRARY_PATH=/usr/local/lib",
	}, "")
	if err != nil {
		t.Fatalf("stableDiffusionCPPEnvironment: %v", err)
	}

	if got := envValue(env, "DYLD_LIBRARY_PATH"); got != "/tmp/managed-image:/opt/lib" {
		t.Fatalf("unexpected DYLD_LIBRARY_PATH: %q", got)
	}
	if got := envValue(env, "DYLD_FALLBACK_LIBRARY_PATH"); got != "/tmp/managed-image:/usr/local/lib" {
		t.Fatalf("unexpected DYLD_FALLBACK_LIBRARY_PATH: %q", got)
	}
}

func TestStableDiffusionCPPEnvironmentAvoidsDuplicateExecutableDir(t *testing.T) {
	originalGOOS := managedImageBackendGOOS
	managedImageBackendGOOS = "darwin"
	t.Cleanup(func() {
		managedImageBackendGOOS = originalGOOS
	})

	env, err := stableDiffusionCPPEnvironment("/tmp/managed-image/sd-cli", []string{
		"DYLD_LIBRARY_PATH=/tmp/managed-image:/opt/lib",
	}, "")
	if err != nil {
		t.Fatalf("stableDiffusionCPPEnvironment: %v", err)
	}

	if got := envValue(env, "DYLD_LIBRARY_PATH"); got != "/tmp/managed-image:/opt/lib" {
		t.Fatalf("unexpected deduplicated DYLD_LIBRARY_PATH: %q", got)
	}
}

func TestStableDiffusionCPPEnvironmentSkipsNonDarwin(t *testing.T) {
	originalGOOS := managedImageBackendGOOS
	managedImageBackendGOOS = "linux"
	t.Cleanup(func() {
		managedImageBackendGOOS = originalGOOS
	})

	env, err := stableDiffusionCPPEnvironment("/tmp/managed-image/sd-cli", []string{"FOO=bar"}, "")
	if err != nil {
		t.Fatalf("stableDiffusionCPPEnvironment: %v", err)
	}
	if env != nil {
		t.Fatalf("expected nil environment override on non-darwin host, got %#v", env)
	}
}

func TestStableDiffusionCPPEnvironmentAddsManagedCUDAPathOnWindows(t *testing.T) {
	originalGOOS := managedImageBackendGOOS
	managedImageBackendGOOS = "windows"
	t.Cleanup(func() {
		managedImageBackendGOOS = originalGOOS
	})

	cudaRuntimeDir := writeManagedImageCUDARuntimeFixtures(t)
	env, err := stableDiffusionCPPEnvironment(`C:\managed-image\sd-server.exe`, []string{
		"Path=C:\\Windows\\System32",
	}, cudaRuntimeDir)
	if err != nil {
		t.Fatalf("stableDiffusionCPPEnvironment: %v", err)
	}

	if got := envValue(env, "PATH"); !strings.HasPrefix(got, cudaRuntimeDir+string(os.PathListSeparator)) {
		t.Fatalf("expected PATH to prepend CUDA runtime dir, got %q", got)
	}
	if strings.Count(envValue(env, "PATH"), cudaRuntimeDir) != 1 {
		t.Fatalf("expected CUDA runtime dir once in PATH, got %q", envValue(env, "PATH"))
	}
}

func TestStableDiffusionCPPEnvironmentRejectsIncompleteManagedCUDAPathOnWindows(t *testing.T) {
	originalGOOS := managedImageBackendGOOS
	managedImageBackendGOOS = "windows"
	t.Cleanup(func() {
		managedImageBackendGOOS = originalGOOS
	})

	cudaRuntimeDir := t.TempDir()
	for _, artifact := range stableDiffusionCPPCUDARequiredArtifacts[:len(stableDiffusionCPPCUDARequiredArtifacts)-1] {
		if err := os.WriteFile(filepath.Join(cudaRuntimeDir, artifact), []byte("dll"), 0o755); err != nil {
			t.Fatalf("write %s: %v", artifact, err)
		}
	}

	_, err := stableDiffusionCPPEnvironment(`C:\managed-image\sd-server.exe`, []string{
		"PATH=C:\\Windows\\System32",
	}, cudaRuntimeDir)
	if err == nil {
		t.Fatal("expected incomplete CUDA runtime dir to fail")
	}
	if !strings.Contains(err.Error(), "shared CUDA dependency DLL set is incomplete") {
		t.Fatalf("unexpected CUDA runtime dir error: %v", err)
	}
}

func TestParseManagedImageOptionsSupportsBooleanAccelerationFlags(t *testing.T) {
	message := dynamicpb.NewMessage(modelOptionsMessageDescriptor)
	setStringField(message, "ModelPath", "/tmp/models")
	setStringField(message, "ModelFile", "model.gguf")
	setBoolField(message, "diffusion_fa", true)
	setBoolField(message, "offload_to_cpu", true)
	state, err := decodeLoadModelState(message)
	if err != nil {
		t.Fatalf("decodeLoadModelState: %v", err)
	}
	if state.Options.OffloadParamsToCPU == nil || !*state.Options.OffloadParamsToCPU {
		t.Fatalf("expected offload_to_cpu=true, got %#v", state.Options.OffloadParamsToCPU)
	}
	if state.Options.DiffusionFA == nil || !*state.Options.DiffusionFA {
		t.Fatalf("expected diffusion_fa=true, got %#v", state.Options.DiffusionFA)
	}
}

func TestParseManagedImageOptionsSupportsIdeogram4Components(t *testing.T) {
	modelsRoot := t.TempDir()
	mainUncond := filepath.Join(modelsRoot, "ideogram4-uncond.gguf")
	vae := filepath.Join(modelsRoot, "ae.safetensors")
	llm := filepath.Join(modelsRoot, "Qwen3-VL-8B-Instruct-Q8_0.gguf")
	for _, path := range []string{mainUncond, vae, llm} {
		if err := os.WriteFile(path, []byte("model"), 0o600); err != nil {
			t.Fatalf("write component fixture %s: %v", path, err)
		}
	}

	options, err := normalizeStableDiffusionCPPComponents([]managedImageComponent{
		{OccurrenceID: "uncond", Role: "uncond", ComponentKind: "uncond_diffusion", EngineSlot: "uncond_diffusion_model", Path: mainUncond},
		{OccurrenceID: "vae", Role: "vae", ComponentKind: "vae", EngineSlot: "vae_path", Path: vae},
		{OccurrenceID: "text", Role: "text_encoder", ComponentKind: "text_encoder", EngineSlot: "llm_path", Path: llm},
	})
	if err != nil {
		t.Fatalf("normalizeStableDiffusionCPPComponents: %v", err)
	}

	components := (managedImageOptions{Components: options}).ComponentsBySlot()
	if got := components["uncond_diffusion_model"]; got != mainUncond {
		t.Fatalf("unexpected uncond_diffusion_model path: %q", got)
	}
	if got := components["vae_path"]; got != vae {
		t.Fatalf("unexpected vae_path: %q", got)
	}
	if got := components["llm_path"]; got != llm {
		t.Fatalf("unexpected llm_path: %q", got)
	}
}

func TestParseManagedImageOptionsRejectsUnsupportedStableDiffusionSlot(t *testing.T) {
	_, err := normalizeStableDiffusionCPPComponents([]managedImageComponent{{OccurrenceID: "unknown", EngineSlot: "unsupported_tensor_path", Path: filepath.Join(t.TempDir(), "model.gguf")}})
	if err == nil {
		t.Fatal("expected unsupported stable-diffusion slot to fail-close")
	}
	if !strings.Contains(err.Error(), `unsupported managed image component slot "unsupported_tensor_path"`) {
		t.Fatalf("unexpected parse error: %v", err)
	}
}

func TestParseManagedImageOptionsRejectsDuplicateComponentSlot(t *testing.T) {
	modelsRoot := t.TempDir()
	vaePath := filepath.Join(modelsRoot, "ae.safetensors")
	if err := os.WriteFile(vaePath, []byte("vae"), 0o600); err != nil {
		t.Fatalf("write vae fixture: %v", err)
	}

	_, err := normalizeStableDiffusionCPPComponents([]managedImageComponent{
		{OccurrenceID: "vae-one", Order: 0, Role: "vae", EngineSlot: "vae_path", Path: vaePath},
		{OccurrenceID: "vae-two", Order: 1, Role: "vae", EngineSlot: "vae_path", Path: vaePath},
	})
	if err == nil {
		t.Fatal("expected duplicate component slot to fail-close")
	}
	if !strings.Contains(err.Error(), `duplicate managed image component slot "vae_path"`) {
		t.Fatalf("unexpected duplicate slot error: %v", err)
	}
}

func TestStableDiffusionCPPResidentStartupArgsIncludeUncondDiffusionModel(t *testing.T) {
	modelPath, _ := writeManagedImageModelFixtures(t)
	uncondPath := filepath.Join(t.TempDir(), "ideogram4-uncond.gguf")
	if err := os.WriteFile(uncondPath, []byte("uncond"), 0o600); err != nil {
		t.Fatalf("write uncond fixture: %v", err)
	}

	args, err := stableDiffusionCPPResidentStartupArgs(stableDiffusionCPPResidentConfig{
		ModelPath: modelPath,
		Components: []managedImageComponent{
			{OccurrenceID: "uncond", Role: "uncond", EngineSlot: "uncond_diffusion_model", Path: uncondPath},
		},
	}, 8188)
	if err != nil {
		t.Fatalf("startup args: %v", err)
	}

	if got := strings.Join(args, " "); !strings.Contains(got, "--uncond-diffusion-model "+uncondPath) {
		t.Fatalf("expected uncond diffusion model arg, got %q", got)
	}
}

func TestStableDiffusionCPPResidentStartupArgsCloseQwenEditLoadContract(t *testing.T) {
	modelPath, _ := writeManagedImageModelFixtures(t)
	args, err := stableDiffusionCPPResidentStartupArgs(stableDiffusionCPPResidentConfig{
		ModelPath: modelPath,
		FlowShift: 3, QwenImageZeroCondT: true,
	}, 8188)
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{
		"--completed-ttl-seconds 30",
		"--flow-shift 3",
		"--model-args qwen_image_zero_cond_t=true",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("Qwen edit startup args %q omit %q", joined, want)
		}
	}
}

func TestStableDiffusionCPPResidentStartupArgsRejectsInvalidComponents(t *testing.T) {
	modelPath, _ := writeManagedImageModelFixtures(t)
	cases := []struct {
		name      string
		component managedImageComponent
		want      string
	}{
		{
			name:      "unknown slot",
			component: managedImageComponent{EngineSlot: "other_model", Path: "other.gguf"},
			want:      `unsupported managed image component slot "other_model"`,
		},
		{
			name:      "empty slot",
			component: managedImageComponent{Path: "other.gguf"},
			want:      "managed image component slot is required",
		},
		{
			name:      "empty path",
			component: managedImageComponent{OccurrenceID: "vae", EngineSlot: "vae_path"},
			want:      `managed image component path is required for slot "vae_path"`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := stableDiffusionCPPResidentStartupArgs(stableDiffusionCPPResidentConfig{
				ModelPath:  modelPath,
				Components: []managedImageComponent{tc.component},
			}, 8188)
			if err == nil {
				t.Fatal("expected invalid component to fail startup args")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("unexpected startup args error: %v", err)
			}
		})
	}
}

func TestStableDiffusionCPPResidentStartupArgsIgnoresComponentOptionOrder(t *testing.T) {
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	llmPath := filepath.Join(t.TempDir(), "Qwen3-VL-8B-Instruct-Q8_0.gguf")
	if err := os.WriteFile(llmPath, []byte("llm"), 0o600); err != nil {
		t.Fatalf("write llm fixture: %v", err)
	}

	first, err := stableDiffusionCPPResidentStartupArgs(stableDiffusionCPPResidentConfig{
		ModelPath: modelPath,
		Components: []managedImageComponent{
			{OccurrenceID: "text", Role: "text", EngineSlot: "llm_path", Path: llmPath},
			{OccurrenceID: "vae", Role: "vae", EngineSlot: "vae_path", Path: vaePath},
		},
	}, 8188)
	if err != nil {
		t.Fatalf("startup args first: %v", err)
	}
	second, err := stableDiffusionCPPResidentStartupArgs(stableDiffusionCPPResidentConfig{
		ModelPath: modelPath,
		Components: []managedImageComponent{
			{OccurrenceID: "vae", Role: "vae", EngineSlot: "vae_path", Path: vaePath},
			{OccurrenceID: "text", Role: "text", EngineSlot: "llm_path", Path: llmPath},
		},
	}, 8188)
	if err != nil {
		t.Fatalf("startup args second: %v", err)
	}
	if strings.Join(first, "\x00") != strings.Join(second, "\x00") {
		t.Fatalf("expected deterministic startup args, got first=%v second=%v", first, second)
	}
}

func TestStableDiffusionCPPResidentFingerprintIgnoresComponentOptionOrder(t *testing.T) {
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	llmPath := filepath.Join(t.TempDir(), "Qwen3-VL-8B-Instruct-Q8_0.gguf")
	if err := os.WriteFile(llmPath, []byte("llm"), 0o600); err != nil {
		t.Fatalf("write llm fixture: %v", err)
	}

	first, err := stableDiffusionCPPResidentConfigFromLoad(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "text", Role: "text", EngineSlot: "llm_path", Path: llmPath},
				{OccurrenceID: "vae", Role: "vae", EngineSlot: "vae_path", Path: vaePath},
			},
		},
	})
	if err != nil {
		t.Fatalf("config first: %v", err)
	}
	second, err := stableDiffusionCPPResidentConfigFromLoad(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "vae", Role: "vae", EngineSlot: "vae_path", Path: vaePath},
				{OccurrenceID: "text", Role: "text", EngineSlot: "llm_path", Path: llmPath},
			},
		},
	})
	if err != nil {
		t.Fatalf("config second: %v", err)
	}

	if fmt.Sprintf("%#v", first.Components) != fmt.Sprintf("%#v", second.Components) {
		t.Fatalf("expected canonical component ordering, got first=%#v second=%#v", first.Components, second.Components)
	}
	firstFingerprint, err := stableDiffusionCPPResidentFingerprint(first)
	if err != nil {
		t.Fatalf("fingerprint first: %v", err)
	}
	secondFingerprint, err := stableDiffusionCPPResidentFingerprint(second)
	if err != nil {
		t.Fatalf("fingerprint second: %v", err)
	}
	if firstFingerprint != secondFingerprint {
		t.Fatalf("expected identical fingerprints for same component set, got %q and %q", firstFingerprint, secondFingerprint)
	}
}

func TestStableDiffusionCPPResidentRejectsDuplicateComponentSlot(t *testing.T) {
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	_, vaePath2 := writeManagedImageModelFixtures(t)

	err := validateManagedImageLoadState(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "vae-one", Order: 0, Role: "vae", EngineSlot: "vae_path", Path: vaePath},
				{OccurrenceID: "vae-two", Order: 1, Role: "vae", EngineSlot: "vae_path", Path: vaePath2},
			},
		},
	})
	if err == nil {
		t.Fatal("expected duplicate component slot to fail-close")
	}
	if !strings.Contains(err.Error(), `duplicate managed image component slot "vae_path"`) {
		t.Fatalf("unexpected duplicate slot error: %v", err)
	}
}

func TestValidateManagedImageLoadStateAllowsRoleScopedOccurrenceOrdinals(t *testing.T) {
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	llmPath := filepath.Join(t.TempDir(), "Qwen3-4B-Q4_K_M.gguf")
	if err := os.WriteFile(llmPath, []byte("llm"), 0o600); err != nil {
		t.Fatalf("write llm fixture: %v", err)
	}

	err := validateManagedImageLoadState(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{
					OccurrenceID:  "companion.text-encoder",
					Order:         0,
					Role:          "text_encoder",
					ComponentKind: "chat",
					EngineSlot:    "llm_path",
					Path:          llmPath,
					Required:      true,
				},
				{
					OccurrenceID:  "companion.vae",
					Order:         0,
					Role:          "vae",
					ComponentKind: "vae",
					EngineSlot:    "vae_path",
					Path:          vaePath,
					Required:      true,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("role-scoped occurrence ordinals must remain independent: %v", err)
	}
}

func TestValidateManagedImageLoadStateRejectsDuplicateOrdinalWithinRole(t *testing.T) {
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	err := validateManagedImageLoadState(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "vae.primary", Order: 0, Role: "vae", EngineSlot: "vae_path", Path: vaePath},
				{OccurrenceID: "vae.secondary", Order: 0, Role: "vae", EngineSlot: "vae_path", Path: vaePath},
			},
		},
	})
	if err == nil || !strings.Contains(err.Error(), `duplicate managed image component order 0 for role "vae"`) {
		t.Fatalf("duplicate role-scoped ordinal error = %v", err)
	}
}

func TestValidateManagedImageLoadStateRejectsInvalidComponentStates(t *testing.T) {
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	missingPath := filepath.Join(t.TempDir(), "missing.safetensors")
	cases := []struct {
		name       string
		components []managedImageComponent
		want       string
	}{
		{
			name:       "unknown slot",
			components: []managedImageComponent{{EngineSlot: "other_model", Path: vaePath}},
			want:       `unsupported managed image component slot "other_model"`,
		},
		{
			name:       "empty slot",
			components: []managedImageComponent{{Path: vaePath}},
			want:       "managed image component slot is required",
		},
		{
			name:       "empty path",
			components: []managedImageComponent{{OccurrenceID: "vae", EngineSlot: "vae_path"}},
			want:       `managed image component path is required for slot "vae_path"`,
		},
		{
			name:       "missing file",
			components: []managedImageComponent{{OccurrenceID: "vae", EngineSlot: "vae_path", Path: missingPath}},
			want:       "managed image option path unavailable",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateManagedImageLoadState(loadModelState{
				ModelPath: modelPath,
				Options:   managedImageOptions{Components: tc.components},
			})
			if err == nil {
				t.Fatal("expected invalid component state to fail")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("unexpected validation error: %v", err)
			}
		})
	}
}

func TestStableDiffusionCPPDriverUsesResidentServerAndWritesArtifact(t *testing.T) {
	cliPath, serverPath := writeManagedImageExecutableFixtures(t)
	modelPath, vaePath := writeManagedImageModelFixtures(t)

	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatalf("newStableDiffusionCPPDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)

	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }
	driver.generateRequester = func(_ context.Context, _ *http.Client, endpoint string, _ loadModelState, req imageGenerateState, _ func(imageGenerateProgress) error) ([]byte, error) {
		if endpoint == "" {
			t.Fatal("expected resident endpoint")
		}
		if got := strings.TrimSpace(req.Sampler); got != "euler" {
			t.Fatalf("unexpected sampler passed to resident request: %q", got)
		}
		if got := strings.TrimSpace(req.Scheduler); got != "discrete" {
			t.Fatalf("unexpected scheduler passed to resident request: %q", got)
		}
		if got := strings.TrimSpace(req.PositivePrompt); got != "orange cat" {
			t.Fatalf("unexpected prompt: %q", got)
		}
		return []byte("png"), nil
	}

	state := loadModelState{
		ModelPath: modelPath,
		Threads:   4,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "vae", EngineSlot: "vae_path", Path: vaePath},
			},
			DiffusionFA: testBoolPtr(true),
		},
	}
	if _, err := driver.LoadModel(state); err != nil {
		t.Fatalf("LoadModel: %v", err)
	}
	generated, err := driver.GenerateImage(context.Background(), state, imageGenerateState{
		Mode:           ImageRequestModeTextToImage,
		PositivePrompt: "orange cat",
		Sampler:        "euler",
		Scheduler:      "discrete",
		Width:          512,
		Height:         512,
		Step:           15,
	}, nil)
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}

	if commandState.startCount != 1 {
		t.Fatalf("expected one resident start, got %d", commandState.startCount)
	}
	if got := commandState.executables[0]; got != serverPath {
		t.Fatalf("expected sd-server executable, got %q want %q", got, serverPath)
	}
	if got := strings.Join(commandState.args[0], " "); strings.Contains(got, "sd-cli") {
		t.Fatalf("expected resident server args, got %q", got)
	}
	if got := strings.Join(commandState.args[0], " "); !strings.Contains(got, "--diffusion-model "+modelPath) {
		t.Fatalf("expected diffusion model arg, got %q", got)
	}
	if got := strings.Join(commandState.args[0], " "); !strings.Contains(got, "--vae "+vaePath) {
		t.Fatalf("expected vae arg, got %q", got)
	}
	if string(generated.Payload) != "png" {
		t.Fatalf("private result payload=%q", generated.Payload)
	}
}

func TestStableDiffusionCPPDriverPassesManagedCUDAPathToResidentCommand(t *testing.T) {
	originalGOOS := managedImageBackendGOOS
	managedImageBackendGOOS = "windows"
	t.Cleanup(func() {
		managedImageBackendGOOS = originalGOOS
	})

	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, _ := writeManagedImageModelFixtures(t)
	cudaRuntimeDir := writeManagedImageCUDARuntimeFixtures(t)

	driverAny, err := newBackendDriver(ServerConfig{
		Driver:            "stable-diffusion.cpp",
		BackendExecutable: cliPath,
		WorkingDir:        filepath.Dir(cliPath),
		CUDARuntimeDir:    cudaRuntimeDir,
	})
	if err != nil {
		t.Fatalf("newBackendDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)

	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }

	if _, err := driver.LoadModel(loadModelState{ModelPath: modelPath}); err != nil {
		t.Fatalf("LoadModel: %v", err)
	}

	if len(commandState.envs) != 1 {
		t.Fatalf("expected one resident env capture, got %d", len(commandState.envs))
	}
	if got := envValue(commandState.envs[0], "PATH"); !strings.HasPrefix(got, cudaRuntimeDir+string(os.PathListSeparator)) {
		t.Fatalf("expected resident PATH to prepend CUDA runtime dir, got %q", got)
	}
}

func TestMetalDevelopmentArchiveLoadsResidentImage(t *testing.T) {
	driver := &fakeBackendDriver{}
	server := &Server{driver: driver, videoPackage: videoPackageIdentity{ArchiveSHA256: stableDiffusionVideoDarwinMetalArchiveSHA256}}
	address, stop := startVideoTestServer(t, server)
	defer stop()
	model, _ := writeManagedImageModelFixtures(t)
	_, err := LoadModel(t.Context(), LoadModelRequest{
		BackendAddress: address, ModelPath: model, ModelsRoot: filepath.Dir(model),
	})
	if err != nil || len(driver.loads) != 1 {
		t.Fatalf("Metal archive load: %v (driver loads=%d)", err, len(driver.loads))
	}
}

func TestStableDiffusionCPPDriverWaitsForGenerationBeforeReplacingOrFreeingResident(t *testing.T) {
	for _, operation := range []string{"replace", "free"} {
		t.Run(operation, func(t *testing.T) {
			executable, _ := writeManagedImageExecutableFixtures(t)
			model, _ := writeManagedImageModelFixtures(t)
			raw, err := newStableDiffusionCPPDriver(executable, filepath.Dir(executable), "")
			if err != nil {
				t.Fatal(err)
			}
			driver := raw.(*stableDiffusionCPPDriver)
			defer func() {
				if err := driver.Shutdown(); err != nil {
					t.Errorf("driver.Shutdown: %v", err)
				}
			}()
			commands := &fakeManagedImageCommandFactoryState{}
			driver.commandFactory = commands.factory
			driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }
			generating, finish := make(chan struct{}), make(chan struct{})
			driver.generateRequester = func(context.Context, *http.Client, string, loadModelState, imageGenerateState, func(imageGenerateProgress) error) ([]byte, error) {
				close(generating)
				<-finish
				if commands.commands[0].interrupted() {
					return nil, errors.New("resident stopped during generation")
				}
				return []byte("image"), nil
			}
			state := loadModelState{ModelPath: model, Threads: 1}
			if _, err := driver.LoadModel(state); err != nil {
				t.Fatal(err)
			}
			generated := make(chan error, 1)
			go func() {
				_, err := driver.GenerateImage(t.Context(), state, imageGenerateState{}, nil)
				generated <- err
			}()
			<-generating
			changed := make(chan error, 1)
			go func() {
				if operation == "free" {
					changed <- driver.Free(state)
					return
				}
				replacement := state
				replacement.Threads++
				_, err := driver.LoadModel(replacement)
				changed <- err
			}()
			select {
			case err := <-changed:
				close(finish)
				generationErr := <-generated
				t.Fatalf("resident mutation completed during generation: mutation=%v generation=%v", err, generationErr)
			case <-time.After(30 * time.Millisecond):
			}
			close(finish)
			if err := <-generated; err != nil {
				t.Fatal(err)
			}
			if err := <-changed; err != nil {
				t.Fatal(err)
			}
			if !commands.commands[0].interrupted() {
				t.Fatal("prior resident survived replacement/free")
			}
		})
	}
}

func TestStableDiffusionCPPDriverRequestSamplingDoesNotRestartResident(t *testing.T) {
	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, _ := writeManagedImageModelFixtures(t)

	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatalf("newStableDiffusionCPPDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)

	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }

	var captured imageGenerateState
	driver.generateRequester = func(_ context.Context, _ *http.Client, _ string, _ loadModelState, request imageGenerateState, _ func(imageGenerateProgress) error) ([]byte, error) {
		captured = request
		return []byte("png"), nil
	}

	initial := loadModelState{ModelPath: modelPath}
	updated := loadModelState{ModelPath: modelPath}
	if _, err := driver.LoadModel(initial); err != nil {
		t.Fatalf("LoadModel(initial): %v", err)
	}
	if _, err := driver.LoadModel(updated); err != nil {
		t.Fatalf("LoadModel(updated): %v", err)
	}
	if commandState.startCount != 1 {
		t.Fatalf("expected cfg/sampler-only changes to avoid restart, got starts=%d", commandState.startCount)
	}
	if _, err := driver.GenerateImage(context.Background(), updated, imageGenerateState{
		Mode:     ImageRequestModeTextToImage,
		CFGScale: 7.5, Sampler: "heun", Scheduler: "karras",
	}, nil); err != nil {
		t.Fatalf("GenerateImage(updated): %v", err)
	}
	if got := strings.TrimSpace(captured.Sampler); got != "heun" {
		t.Fatalf("expected request-time sampler from updated load state, got %q", got)
	}
	if got := strings.TrimSpace(captured.Scheduler); got != "karras" {
		t.Fatalf("expected request-time scheduler from updated load state, got %q", got)
	}
	if captured.CFGScale != 7.5 {
		t.Fatalf("expected request-time cfg_scale from updated load state, got %v", captured.CFGScale)
	}
}

func TestBuildStableDiffusionCPPGenerateRequestUsesNativeSampleParams(t *testing.T) {
	path, payload, err := buildStableDiffusionCPPGenerateRequest(loadModelState{}, imageGenerateState{
		Mode:           ImageRequestModeTextToImage,
		PositivePrompt: "orange cat",
		CFGScale:       7.5,
		Sampler:        "heun",
		Scheduler:      "karras",
		Width:          512,
		Height:         512,
		Step:           15,
	})
	if err != nil {
		t.Fatalf("buildStableDiffusionCPPGenerateRequest: %v", err)
	}
	if path != "/sdcpp/v1/img_gen" {
		t.Fatalf("unexpected path: %q", path)
	}
	sampleParams, ok := payload["sample_params"].(map[string]any)
	if !ok {
		t.Fatalf("missing sample_params: %#v", payload)
	}
	if got := strings.TrimSpace(fmt.Sprint(sampleParams["sample_method"])); got != "heun" {
		t.Fatalf("unexpected sample_method: %q", got)
	}
	if got := strings.TrimSpace(fmt.Sprint(sampleParams["scheduler"])); got != "karras" {
		t.Fatalf("unexpected scheduler: %q", got)
	}
	if got := sampleParams["sample_steps"]; got != int32(15) {
		t.Fatalf("unexpected sample_steps: %#v", got)
	}
	guidance, ok := sampleParams["guidance"].(map[string]any)
	if !ok || guidance["txt_cfg"] != float32(7.5) {
		t.Fatalf("unexpected guidance: %#v", sampleParams["guidance"])
	}
}

func TestBuildStableDiffusionCPPGenerateRequestPreservesExplicitZeroOptions(t *testing.T) {
	_, payload, err := buildStableDiffusionCPPGenerateRequest(loadModelState{}, imageGenerateState{
		Mode:           ImageRequestModeTextToImage,
		PositivePrompt: "orange cat",
		CFGScale:       0,
		Seed:           0,
	})
	if err != nil {
		t.Fatalf("buildStableDiffusionCPPGenerateRequest: %v", err)
	}
	sampleParams := payload["sample_params"].(map[string]any)
	guidance := sampleParams["guidance"].(map[string]any)
	if got, ok := guidance["txt_cfg"]; !ok || got != float32(0) {
		t.Fatalf("expected explicit txt_cfg=0, got value=%v present=%t", got, ok)
	}
	if got, ok := payload["seed"]; !ok || got != int32(0) {
		t.Fatalf("expected explicit seed=0, got value=%v present=%t", got, ok)
	}
}

func TestBuildStableDiffusionCPPGenerateRequestUsesNativeCarriersForEditAndImg2Img(t *testing.T) {
	sourceImage := []byte("source-image")
	path, payload, err := buildStableDiffusionCPPGenerateRequest(loadModelState{}, imageGenerateState{
		Mode: ImageRequestModeInstructionEdit, ReferenceImages: [][]byte{sourceImage}, PositivePrompt: "make it dusk",
	})
	if err != nil {
		t.Fatal(err)
	}
	if path != "/sdcpp/v1/img_gen" {
		t.Fatalf("instruction edit path = %q", path)
	}
	refs, ok := payload["ref_images"].([]string)
	if !ok || len(refs) != 1 || refs[0] != base64.StdEncoding.EncodeToString(sourceImage) {
		t.Fatalf("instruction edit reference payload = %#v", payload)
	}
	for _, legacy := range []string{"extra_images", "init_images", "init_image", "mask", "mask_image"} {
		if _, exists := payload[legacy]; exists {
			t.Fatalf("instruction edit leaked carrier %q: %#v", legacy, payload)
		}
	}

	dir := t.TempDir()
	srcPath := filepath.Join(dir, "src.png")
	maskPath := filepath.Join(dir, "mask.png")
	if err := os.WriteFile(srcPath, sourceImage, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(maskPath, []byte("mask-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	path, img2img, err := buildStableDiffusionCPPGenerateRequest(loadModelState{}, imageGenerateState{
		Mode: ImageRequestModeImageToImage, Src: srcPath, Mask: maskPath, PositivePrompt: "inpaint",
	})
	if err != nil || path != "/sdcpp/v1/img_gen" {
		t.Fatalf("img2img build path=%q err=%v", path, err)
	}
	if img2img["init_image"] != base64.StdEncoding.EncodeToString(sourceImage) || img2img["mask_image"] != base64.StdEncoding.EncodeToString([]byte("mask-bytes")) {
		t.Fatalf("img2img native carriers = %#v", img2img)
	}
}

func TestDecodeNativeImageJobResultRejectsInvalidResults(t *testing.T) {
	encoded := base64.StdEncoding.EncodeToString([]byte("png"))
	for _, job := range []nativeImageJob{
		{ID: "j1", Kind: "img_gen", Status: "completed"},
		{ID: "j2", Kind: "img_gen", Status: "completed", Result: &struct {
			OutputFormat string `json:"output_format"`
			Images       []struct {
				Index  int    `json:"index"`
				Base64 string `json:"b64_json"`
			} `json:"images"`
		}{OutputFormat: "jpeg", Images: []struct {
			Index  int    `json:"index"`
			Base64 string `json:"b64_json"`
		}{{Index: 0, Base64: encoded}}}},
		{ID: "j3", Kind: "img_gen", Status: "completed", Result: &struct {
			OutputFormat string `json:"output_format"`
			Images       []struct {
				Index  int    `json:"index"`
				Base64 string `json:"b64_json"`
			} `json:"images"`
		}{OutputFormat: "png", Images: []struct {
			Index  int    `json:"index"`
			Base64 string `json:"b64_json"`
		}{{Index: 0, Base64: encoded}, {Index: 1, Base64: encoded}}}},
		{ID: "j4", Kind: "img_gen", Status: "completed", Result: &struct {
			OutputFormat string `json:"output_format"`
			Images       []struct {
				Index  int    `json:"index"`
				Base64 string `json:"b64_json"`
			} `json:"images"`
		}{OutputFormat: "png", Images: []struct {
			Index  int    `json:"index"`
			Base64 string `json:"b64_json"`
		}{{Index: 1, Base64: encoded}}}},
	} {
		if _, err := decodeNativeImageJobResult(job); err == nil {
			t.Fatalf("invalid native job result was accepted: %+v", job)
		}
	}
}

func TestStableDiffusionCPPDriverProgressErrorCancelsRequesterContext(t *testing.T) {
	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, _ := writeManagedImageModelFixtures(t)
	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatal(err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)
	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }

	ctxCanceledAfterProgressErr := false
	sentinel := errors.New("bad progress")
	driver.generateRequester = func(ctx context.Context, _ *http.Client, _ string, _ loadModelState, _ imageGenerateState, onProgress func(imageGenerateProgress) error) ([]byte, error) {
		if err := onProgress(imageGenerateProgress{CurrentStep: 1, TotalSteps: 4, ProgressPercent: 25}); err != nil {
			ctxCanceledAfterProgressErr = ctx.Err() != nil
			return nil, err
		}
		return []byte("png"), nil
	}
	state := loadModelState{ModelPath: modelPath}
	if _, err := driver.LoadModel(state); err != nil {
		t.Fatal(err)
	}
	_, err = driver.GenerateImage(context.Background(), state, imageGenerateState{Mode: ImageRequestModeTextToImage, Step: 4}, func(imageGenerateProgress) error {
		return sentinel
	})
	if !errors.Is(err, sentinel) || !ctxCanceledAfterProgressErr {
		t.Fatalf("progress err=%v ctxCanceled=%t", err, ctxCanceledAfterProgressErr)
	}
}

func TestStableDiffusionCPPDriverConfigChangeRestartsResident(t *testing.T) {
	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	_, vaePath2 := writeManagedImageModelFixtures(t)

	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatalf("newStableDiffusionCPPDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)

	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }
	driver.generateRequester = func(_ context.Context, _ *http.Client, _ string, _ loadModelState, _ imageGenerateState, _ func(imageGenerateProgress) error) ([]byte, error) {
		return []byte("png"), nil
	}

	if _, err := driver.LoadModel(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "vae", EngineSlot: "vae_path", Path: vaePath},
			},
		},
	}); err != nil {
		t.Fatalf("LoadModel(first): %v", err)
	}
	firstCommand := commandState.commands[0]
	if _, err := driver.LoadModel(loadModelState{
		ModelPath: modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{
				{OccurrenceID: "vae", EngineSlot: "vae_path", Path: vaePath2},
			},
		},
	}); err != nil {
		t.Fatalf("LoadModel(second): %v", err)
	}

	if commandState.startCount != 2 {
		t.Fatalf("expected changed resident config to restart, got starts=%d", commandState.startCount)
	}
	if !firstCommand.interrupted() {
		t.Fatal("expected first resident command to be interrupted on restart")
	}
}

func TestStableDiffusionCPPDriverFreeStopsResident(t *testing.T) {
	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, _ := writeManagedImageModelFixtures(t)

	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatalf("newStableDiffusionCPPDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)

	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }
	driver.generateRequester = func(_ context.Context, _ *http.Client, _ string, _ loadModelState, _ imageGenerateState, _ func(imageGenerateProgress) error) ([]byte, error) {
		return []byte("png"), nil
	}

	state := loadModelState{ModelPath: modelPath}
	if _, err := driver.LoadModel(state); err != nil {
		t.Fatalf("LoadModel: %v", err)
	}
	if err := driver.Free(state); err != nil {
		t.Fatalf("Free: %v", err)
	}
	if len(commandState.commands) != 1 || !commandState.commands[0].interrupted() {
		t.Fatal("expected free to stop the resident command")
	}
}

func TestStableDiffusionCPPDriverShutdownStopsResident(t *testing.T) {
	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, _ := writeManagedImageModelFixtures(t)

	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatalf("newStableDiffusionCPPDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)

	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }

	if _, err := driver.LoadModel(loadModelState{ModelPath: modelPath}); err != nil {
		t.Fatalf("LoadModel: %v", err)
	}
	shutdownDriver, ok := any(driver).(interface{ Shutdown() error })
	if !ok {
		t.Fatal("expected stableDiffusionCPPDriver to expose shutdown")
	}
	if err := shutdownDriver.Shutdown(); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	if len(commandState.commands) != 1 || !commandState.commands[0].interrupted() {
		t.Fatal("expected shutdown to stop the resident command")
	}
}

func TestStableDiffusionCPPDriverGenerateWithoutLoadFailsClosed(t *testing.T) {
	driver := &stableDiffusionCPPDriver{}
	_, err := driver.GenerateImage(context.Background(), loadModelState{}, imageGenerateState{}, nil)
	if err == nil || !strings.Contains(err.Error(), "not loaded") {
		t.Fatalf("expected generate without load failure, got %v", err)
	}
}

func TestServerEndToEndOrderedMultiRefMaskInitAndStrengthReachSDCPPJSONPayload(t *testing.T) {
	originalPoll := nativeImageJobPollInterval
	nativeImageJobPollInterval = 5 * time.Millisecond
	t.Cleanup(func() { nativeImageJobPollInterval = originalPoll })

	cliPath, _ := writeManagedImageExecutableFixtures(t)
	modelPath, vaePath := writeManagedImageModelFixtures(t)
	modelsRoot := filepath.Dir(modelPath)

	var (
		payloadMu       sync.Mutex
		capturedPayload map[string]any
	)
	outputPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 1, 2, 3, 4}
	sdServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/sdcpp/v1/img_gen":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode img_gen payload: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			payloadMu.Lock()
			capturedPayload = body
			payloadMu.Unlock()
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"id":"job_multiref","kind":"img_gen","status":"queued"}`))
		case "/sdcpp/v1/jobs/job_multiref":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "job_multiref",
				"kind":   "img_gen",
				"status": "completed",
				"result": map[string]any{
					"output_format": "png",
					"images": []any{
						map[string]any{"index": 0, "b64_json": base64.StdEncoding.EncodeToString(outputPNG)},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer sdServer.Close()

	driverAny, err := newStableDiffusionCPPDriver(cliPath, filepath.Dir(cliPath), "")
	if err != nil {
		t.Fatalf("newStableDiffusionCPPDriver: %v", err)
	}
	driver := driverAny.(*stableDiffusionCPPDriver)
	commandState := &fakeManagedImageCommandFactoryState{}
	driver.commandFactory = commandState.factory
	driver.readinessProbe = func(context.Context, *http.Client, string) error { return nil }
	// Point the real defaultStableDiffusionCPPGenerateRequester at our httptest sd-server.
	driver.generateRequester = func(ctx context.Context, _ *http.Client, _ string, loaded loadModelState, req imageGenerateState, onProgress func(imageGenerateProgress) error) ([]byte, error) {
		return defaultStableDiffusionCPPGenerateRequester(ctx, sdServer.Client(), sdServer.URL, loaded, req, onProgress)
	}

	srv := &Server{driver: driver}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = listener.Close() }()
	grpcServer := grpc.NewServer(grpc.UnknownServiceHandler(srv.handleUnknownMethod))
	defer grpcServer.Stop()
	go func() { _ = grpcServer.Serve(listener) }()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := LoadModel(ctx, LoadModelRequest{
		BackendAddress: listener.Addr().String(),
		ModelsRoot:     modelsRoot,
		ModelPath:      modelPath,
		Components: []ComponentBinding{
			{OccurrenceID: "vae", Order: 0, Role: "vae", ComponentKind: "vae", EngineSlot: "vae_path", Path: vaePath, Required: true},
		},
	}); err != nil {
		t.Fatalf("LoadModel: %v", err)
	}

	ref0 := []byte("IMAGE-0-SUBJECT-PORTRAIT")
	ref1 := []byte("IMAGE-1-OUTFIT-GARMENT")
	ref2 := []byte("IMAGE-2-POSE-SKELETON")
	initBytes := []byte("IMAGE-INIT-CANVAS")
	maskBytes := []byte("IMAGE-MASK-REGION")
	strength := float32(0.72)

	res, err := GenerateImage(ctx, ImageRequest{
		BackendAddress:  listener.Addr().String(),
		Mode:            ImageRequestModeInstructionEdit,
		PositivePrompt:  "subject wearing outfit in target pose",
		NegativePrompt:  "blurry, artifacts",
		Width:           512,
		Height:          512,
		Step:            12,
		Seed:            42,
		CFGScale:        2.5,
		Sampler:         "euler",
		ReferenceImages: [][]byte{ref0, ref1, ref2},
		InitImage:       initBytes,
		MaskImage:       maskBytes,
		Strength:        &strength,
	})
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if !bytes.Equal(res.Payload, outputPNG) {
		t.Fatalf("result payload mismatch: got %x want %x", res.Payload, outputPNG)
	}

	payloadMu.Lock()
	got := capturedPayload
	payloadMu.Unlock()
	if got == nil {
		t.Fatal("sd-server never received /sdcpp/v1/img_gen payload")
	}
	rawRefs, ok := got["ref_images"].([]any)
	if !ok || len(rawRefs) != 3 {
		t.Fatalf("ref_images = %#v, want 3 ordered entries", got["ref_images"])
	}
	wantRefs := []string{
		base64.StdEncoding.EncodeToString(ref0),
		base64.StdEncoding.EncodeToString(ref1),
		base64.StdEncoding.EncodeToString(ref2),
	}
	for i, want := range wantRefs {
		if rawRefs[i] != want {
			t.Fatalf("ref_images[%d] = %v, want %q", i, rawRefs[i], want)
		}
	}
	if got["init_image"] != base64.StdEncoding.EncodeToString(initBytes) {
		t.Fatalf("init_image = %v, want %q", got["init_image"], base64.StdEncoding.EncodeToString(initBytes))
	}
	if got["mask_image"] != base64.StdEncoding.EncodeToString(maskBytes) {
		t.Fatalf("mask_image = %v, want %q", got["mask_image"], base64.StdEncoding.EncodeToString(maskBytes))
	}
	if gotStrength, ok := got["strength"].(float64); !ok || math.Abs(gotStrength-0.72) > 1e-4 {
		t.Fatalf("strength = %#v, want ~0.72", got["strength"])
	}
	if got["negative_prompt"] != "blurry, artifacts" {
		t.Fatalf("negative_prompt = %#v", got["negative_prompt"])
	}
	if _, leaked := got["control_image"]; leaked {
		t.Fatalf("unexpected control_image leaked into multi-ref payload: %#v", got)
	}
}

func TestBuildStableDiffusionCPPGenerateRequestRejectsUnencodableCombinations(t *testing.T) {
	loadedWithCN := loadModelState{
		Options: managedImageOptions{
			Checkpoint: true,
			Components: []managedImageComponent{{OccurrenceID: "cn", EngineSlot: "control_net_path", Path: "control.safetensors"}},
		},
	}
	badHigh := float32(1.01)
	badLow := float32(-0.01)
	badNaN := float32(math.NaN())
	validStrength := float32(0.5)

	cases := []struct {
		name   string
		loaded loadModelState
		req    imageGenerateState
		want   string
	}{
		{
			name:   "multiple control images cannot be silently dropped",
			loaded: loadedWithCN,
			req: imageGenerateState{
				Mode:            ImageRequestModeControl,
				ControlImages:   [][]byte{[]byte("c0"), []byte("c1")},
				ControlType:     "canny",
				ControlStrength: 1,
			},
			want: "at most one control_image",
		},
		{
			name:   "control image without loaded controlnet component",
			loaded: loadModelState{},
			req: imageGenerateState{
				Mode:            ImageRequestModeControl,
				ControlImages:   [][]byte{[]byte("c0")},
				ControlType:     "canny",
				ControlStrength: 1,
			},
			want: "control_net_path",
		},
		{
			name:   "mask_image without base ref or init image",
			loaded: loadedWithCN,
			req: imageGenerateState{
				Mode:            ImageRequestModeControl,
				ControlImages:   [][]byte{[]byte("c0")},
				ControlType:     "canny",
				ControlStrength: 1,
				MaskImage:       []byte("mask"),
			},
			want: "mask_image requires",
		},
		{
			name:   "strength without base ref or init image",
			loaded: loadedWithCN,
			req: imageGenerateState{
				Mode:            ImageRequestModeControl,
				ControlImages:   [][]byte{[]byte("c0")},
				ControlType:     "canny",
				ControlStrength: 1,
				Strength:        &validStrength,
			},
			want: "strength requires",
		},
		{
			name:   "strength above 1",
			loaded: loadModelState{},
			req: imageGenerateState{
				Mode:            ImageRequestModeInstructionEdit,
				ReferenceImages: [][]byte{[]byte("ref")},
				Strength:        &badHigh,
			},
			want: "strength must be finite",
		},
		{
			name:   "strength below 0",
			loaded: loadModelState{},
			req: imageGenerateState{
				Mode:            ImageRequestModeInstructionEdit,
				ReferenceImages: [][]byte{[]byte("ref")},
				Strength:        &badLow,
			},
			want: "strength must be finite",
		},
		{
			name:   "strength NaN",
			loaded: loadModelState{},
			req: imageGenerateState{
				Mode:            ImageRequestModeInstructionEdit,
				ReferenceImages: [][]byte{[]byte("ref")},
				Strength:        &badNaN,
			},
			want: "strength must be finite",
		},
		{
			name:   "empty entry inside reference_images",
			loaded: loadModelState{},
			req: imageGenerateState{
				Mode:            ImageRequestModeInstructionEdit,
				ReferenceImages: [][]byte{[]byte("ref0"), {}},
			},
			want: "reference_images[1] is empty",
		},
		{
			name:   "conflicting src path and init_image bytes",
			loaded: loadModelState{},
			req: imageGenerateState{
				Mode:      ImageRequestModeImageToImage,
				Src:       "/tmp/a.png",
				InitImage: []byte("init"),
			},
			want: "both src path and init_image bytes",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := buildStableDiffusionCPPGenerateRequest(tc.loaded, tc.req)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want substring %q", err, tc.want)
			}
		})
	}
}

func TestStableDiffusionCPPExpandedManagedSlotTableAndPathBoundaries(t *testing.T) {
	root := t.TempDir()
	modelPath := filepath.Join(root, "model.gguf")
	if err := os.WriteFile(modelPath, []byte("main"), 0o600); err != nil {
		t.Fatal(err)
	}
	loraDir := filepath.Join(root, "loras")
	if err := os.MkdirAll(loraDir, 0o700); err != nil {
		t.Fatal(err)
	}
	slots := []struct {
		slot string
		flag string
		path string
	}{
		{"clip_g_path", "--clip_g", filepath.Join(root, "clip_g.safetensors")},
		{"clip_vision_path", "--clip_vision", filepath.Join(root, "clip_vision.safetensors")},
		{"llm_vision_path", "--llm_vision", filepath.Join(root, "mmproj.gguf")},
		{"taesd_path", "--taesd", filepath.Join(root, "taesd.safetensors")},
		{"high_noise_diffusion_model", "--high-noise-diffusion-model", filepath.Join(root, "high_noise.gguf")},
		{"photo_maker_path", "--photo-maker", filepath.Join(root, "photomaker.bin")},
		{"lora_model_dir", "--lora-model-dir", loraDir},
	}
	components := make([]managedImageComponent, 0, len(slots))
	for i, entry := range slots {
		if entry.slot != "lora_model_dir" {
			if err := os.WriteFile(entry.path, []byte("weights"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		components = append(components, managedImageComponent{
			OccurrenceID: fmt.Sprintf("occ-%d", i),
			Order:        int32(i),
			Role:         entry.slot,
			EngineSlot:   entry.slot,
			Path:         entry.path,
		})
	}
	state := loadModelState{
		ModelsRoot: root,
		ModelPath:  modelPath,
		Options:    managedImageOptions{Components: components},
	}
	if err := validateManagedImageLoadState(state); err != nil {
		t.Fatalf("validateManagedImageLoadState(expanded slots): %v", err)
	}
	args, err := stableDiffusionCPPResidentStartupArgs(stableDiffusionCPPResidentConfig{
		ModelPath:  modelPath,
		Components: components,
	}, 8188)
	if err != nil {
		t.Fatalf("startup args: %v", err)
	}
	joined := strings.Join(args, " ")
	for _, entry := range slots {
		want := entry.flag + " " + entry.path
		if !strings.Contains(joined, want) {
			t.Fatalf("startup args %q missing %q", joined, want)
		}
	}

	// File slot must reject a directory; directory slot (lora_model_dir) must reject a regular file.
	if err := validateManagedImageLoadState(loadModelState{
		ModelsRoot: root,
		ModelPath:  modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{{OccurrenceID: "bad-dir", Role: "vae", EngineSlot: "vae_path", Path: loraDir}},
		},
	}); err == nil || !strings.Contains(err.Error(), "requires a regular file") {
		t.Fatalf("file slot admitted directory: %v", err)
	}
	if err := validateManagedImageLoadState(loadModelState{
		ModelsRoot: root,
		ModelPath:  modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{{OccurrenceID: "bad-file", Role: "lora", EngineSlot: "lora_model_dir", Path: modelPath}},
		},
	}); err == nil || !strings.Contains(err.Error(), "requires a directory") {
		t.Fatalf("lora_model_dir slot admitted regular file: %v", err)
	}

	// Paths escaping ModelsRoot or starting with '-' (flag injection) must fail closed.
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "user_unverified.safetensors")
	if err := os.WriteFile(outsideFile, []byte("unverified"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := validateManagedImageLoadState(loadModelState{
		ModelsRoot: root,
		ModelPath:  modelPath,
		Options: managedImageOptions{
			Components: []managedImageComponent{{OccurrenceID: "escape", Role: "vae", EngineSlot: "vae_path", Path: outsideFile}},
		},
	}); err == nil || !strings.Contains(err.Error(), "escapes managed root") {
		t.Fatalf("arbitrary path outside ModelsRoot admitted: %v", err)
	}
	if _, err := normalizeStableDiffusionCPPComponents([]managedImageComponent{
		{OccurrenceID: "flag", Role: "vae", EngineSlot: "vae_path", Path: "--inject-flag"},
	}); err == nil || !strings.Contains(err.Error(), "must not begin with '-'") {
		t.Fatalf("leading-dash flag injection path admitted: %v", err)
	}
}

func writeManagedImageExecutableFixtures(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	cliPath := filepath.Join(dir, "sd-cli")
	serverPath := filepath.Join(dir, "sd-server")
	for _, path := range []string{cliPath, serverPath} {
		if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatalf("write executable fixture %s: %v", path, err)
		}
	}
	return cliPath, serverPath
}

func writeManagedImageModelFixtures(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	modelPath := filepath.Join(dir, "model.gguf")
	vaePath := filepath.Join(dir, "ae.safetensors")
	if err := os.WriteFile(modelPath, []byte("gguf"), 0o600); err != nil {
		t.Fatalf("write model fixture: %v", err)
	}
	if err := os.WriteFile(vaePath, []byte("vae"), 0o600); err != nil {
		t.Fatalf("write vae fixture: %v", err)
	}
	return modelPath, vaePath
}

func writeManagedImageCUDARuntimeFixtures(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, artifact := range stableDiffusionCPPCUDARequiredArtifacts {
		if err := os.WriteFile(filepath.Join(dir, artifact), []byte("dll"), 0o755); err != nil {
			t.Fatalf("write CUDA fixture %s: %v", artifact, err)
		}
	}
	return dir
}

func testBoolPtr(value bool) *bool {
	return &value
}

type fakeManagedImageCommandFactoryState struct {
	mu          sync.Mutex
	startCount  int
	executables []string
	args        [][]string
	envs        [][]string
	commands    []*fakeManagedImageCommand
}

func (s *fakeManagedImageCommandFactoryState) factory(_ context.Context, executablePath string, args []string, _ string, env []string) (managedImageCommand, io.ReadCloser, io.ReadCloser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	command := newFakeManagedImageCommand()
	s.startCount++
	s.executables = append(s.executables, executablePath)
	s.args = append(s.args, append([]string(nil), args...))
	s.envs = append(s.envs, append([]string(nil), env...))
	s.commands = append(s.commands, command)
	return command, io.NopCloser(strings.NewReader("")), io.NopCloser(strings.NewReader("")), nil
}

type fakeManagedImageCommand struct {
	mu         sync.Mutex
	waitOnce   sync.Once
	done       chan struct{}
	wasStopped bool
}

func newFakeManagedImageCommand() *fakeManagedImageCommand {
	return &fakeManagedImageCommand{done: make(chan struct{})}
}

func (c *fakeManagedImageCommand) Start() error {
	return nil
}

func (c *fakeManagedImageCommand) Wait() error {
	<-c.done
	return nil
}

func (c *fakeManagedImageCommand) Interrupt() error {
	c.mu.Lock()
	c.wasStopped = true
	c.mu.Unlock()
	c.waitOnce.Do(func() {
		close(c.done)
	})
	return nil
}

func (c *fakeManagedImageCommand) Kill() error {
	return c.Interrupt()
}

func (c *fakeManagedImageCommand) interrupted() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.wasStopped
}

func envValue(env []string, key string) string {
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if strings.EqualFold(name, key) {
			return value
		}
	}
	return ""
}

type waitingHTTPDriver struct {
	fakeBackendDriver
	endpoint string
}

func (d *waitingHTTPDriver) GenerateImage(ctx context.Context, _ loadModelState, _ imageGenerateState, _ func(imageGenerateProgress) error) (*ImageGenerateResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if resp != nil {
		err = errors.Join(err, resp.Body.Close())
	}
	return nil, err
}

func TestServeCancelsActiveResidentRequestOnShutdown(t *testing.T) {
	started, closed := make(chan struct{}), make(chan struct{})
	resident := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { close(started); <-r.Context().Done(); close(closed) }))
	defer resident.Close()
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := probe.Addr().String()
	if err := probe.Close(); err != nil {
		t.Fatal(err)
	}
	server := &Server{driver: &waitingHTTPDriver{endpoint: resident.URL}, loaded: &loadModelState{}}
	lifetime, stop := context.WithCancel(t.Context())
	defer stop()
	client, release := context.WithTimeout(t.Context(), 6*time.Second)
	defer release()
	token := NewWorkerToken()
	done := make(chan error, 1)
	go func() { done <- server.Serve(lifetime, address, token) }()
	go func() {
		_, _ = GenerateImage(WorkerContext(client, token), ImageRequest{BackendAddress: address, Mode: ImageRequestModeTextToImage, PositivePrompt: "test", Width: 512, Height: 512, Step: 8})
	}()
	select {
	case <-started:
	case <-client.Done():
		t.Fatal("resident request did not start")
	}
	stop()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("server shutdown left resident request active")
	}
	select {
	case err := <-done:
		if err != nil && !errors.Is(err, context.Canceled) {
			t.Fatalf("worker shutdown: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("worker did not finish shutdown")
	}
}
