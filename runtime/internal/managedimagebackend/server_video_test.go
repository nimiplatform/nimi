package managedimagebackend

import (
	"context"
	"errors"
	"net"
	"sync"
	"testing"
	"time"
	"unsafe"

	"google.golang.org/grpc"
)

type fakeVideoEngine struct {
	mu          sync.Mutex
	loads       int
	generates   int
	cancels     int
	candidate   VideoCandidate
	generateErr error
	started     chan struct{}
	release     chan struct{}
	startOnce   sync.Once
	cancelOnce  sync.Once
}

func (f *fakeVideoEngine) Load(VideoModelRequest) (bool, error) {
	f.mu.Lock()
	f.loads++
	f.mu.Unlock()
	return false, nil
}

func (f *fakeVideoEngine) Generate(_ context.Context, _ VideoGenerateRequest, progress func(VideoGenerateProgress)) (VideoCandidate, error) {
	f.mu.Lock()
	f.generates++
	f.mu.Unlock()
	if progress != nil {
		progress(VideoGenerateProgress{CurrentStep: 2, TotalSteps: 8})
	}
	if f.started != nil {
		f.startOnce.Do(func() { close(f.started) })
	}
	if f.release != nil {
		<-f.release
	}
	return f.candidate, f.generateErr
}

func (f *fakeVideoEngine) Cancel() error {
	f.mu.Lock()
	f.cancels++
	f.mu.Unlock()
	if f.release != nil {
		f.cancelOnce.Do(func() { close(f.release) })
	}
	return nil
}

func (f *fakeVideoEngine) Free() error { return nil }

func TestManagedVideoClientRejectsProtocolVersionMismatch(t *testing.T) {
	if err := ensureVideoDescriptors(); err != nil {
		t.Fatal(err)
	}
	response := videoOperationResult(true, "loaded", "", false, "test")
	setUint32Field(response, "protocol_version", VideoProtocolVersion+1)
	if _, err := readVideoLoadResult(response); VideoErrorKindOf(err) != VideoErrorProtocolMismatch {
		t.Fatalf("protocol mismatch error = %v", err)
	}
}

func TestManagedVideoProtocolRoundTripAndCompatibilityGate(t *testing.T) {
	engine := &fakeVideoEngine{}
	server := &Server{driver: &fakeBackendDriver{}, videoEngine: engine, videoPackage: videoPackageIdentity{Name: "old-package"}}
	address, stop := startVideoTestServer(t, server)
	defer stop()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err := LoadVideoModel(ctx, validVideoModelRequest(address))
	if VideoErrorKindOf(err) != VideoErrorEngineIncompatible {
		t.Fatalf("compatibility gate error = %v", err)
	}
	engine.mu.Lock()
	loads := engine.loads
	engine.mu.Unlock()
	if loads != 0 {
		t.Fatalf("incompatible package reached FFI load %d times", loads)
	}
}

func TestManagedVideoLoadsWanFromVerifiedPackageWithOlderFamilySnapshot(t *testing.T) {
	engine := &fakeVideoEngine{}
	server := &Server{driver: &fakeBackendDriver{}, videoEngine: engine, videoPackage: h3VideoPackageIdentity()}
	address, stop := startVideoTestServer(t, server)
	defer stop()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	request := validVideoModelRequest(address)
	request.RecipeID = "wan22-ti2v-5b"
	request.ConditioningMode = "wan22-text"
	request.AudioVAEPath = ""
	request.SampleSteps = 50
	if _, err := LoadVideoModel(ctx, request); err != nil {
		t.Fatalf("exact ABI with installation-time family snapshot: %v", err)
	}
	// Generic/custom valid recipe tokens are admitted on verified archives without a hardcoded recipe whitelist.
	request.RecipeID = "sdcpp.video.generic"
	if _, err := LoadVideoModel(ctx, request); err != nil {
		t.Fatalf("generic valid recipe token rejected on verified archive: %v", err)
	}
	// Malformed recipe tokens and invalid conditioning modes remain rejected.
	request.RecipeID = "bad/recipe"
	if _, err := LoadVideoModel(ctx, request); err == nil {
		t.Fatalf("malformed recipe token was accepted")
	}
	request.RecipeID = "sdcpp.video.generic"
	request.ConditioningMode = "unknown-mode"
	if _, err := LoadVideoModel(ctx, request); err == nil {
		t.Fatalf("invalid conditioning mode was accepted")
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if engine.loads != 2 {
		t.Fatalf("FFI loads = %d, want 2 valid recipes", engine.loads)
	}
}

func TestDarwinVideoPackageAdmitsHyperFlowWithExactArchive(t *testing.T) {
	for _, digest := range []string{stableDiffusionVideoDarwinArchiveSHA256, stableDiffusionVideoDarwinMetalArchiveSHA256} {
		identity := videoPackageIdentity{ArchiveSHA256: digest}
		if !identity.hasVerifiedVideoABI() || !identity.supportsRecipe("hyperflow-h3-flash") || !identity.supportsRecipe("sdcpp.video.generic") {
			t.Fatalf("verified Darwin archive %q must admit valid video recipe IDs", digest)
		}
		if identity.supportsRecipe("") || identity.supportsRecipe(" bad/recipe") {
			t.Fatalf("verified Darwin archive %q must reject empty or malformed recipe IDs", digest)
		}
	}
	identity := videoPackageIdentity{SupportedModelFamilies: []string{"hyperflow-h3-flash"}}
	if identity.hasVerifiedVideoABI() || identity.supportsRecipe("hyperflow-h3-flash") {
		t.Fatal("a family marker cannot replace exact native ABI identity")
	}
}

func TestManagedVideoVerifiedArchivesAdmitGenericRecipeAndRejectUnpinned(t *testing.T) {
	verifiedDigests := []string{
		stableDiffusionVideoArchiveSHA256,
		stableDiffusionVideoDarwinArchiveSHA256,
		stableDiffusionVideoDarwinMetalArchiveSHA256,
	}
	validRecipes := []string{
		"minimax-h3",
		"hyperflow-h3-flash",
		"wan22-ti2v-5b",
		"sdcpp.video.generic",
		"community-dit-v2.1",
	}
	invalidRecipes := []string{
		"",
		"   ",
		" leading-space",
		"trailing-space ",
		"bad/path",
		"bad recipe",
		"abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789", // pragma: allowlist secret -- synthetic overlong recipe ID fixture
	}
	for _, digest := range verifiedDigests {
		identity := videoPackageIdentity{ArchiveSHA256: digest}
		if !identity.hasVerifiedVideoABI() {
			t.Fatalf("verified archive %q failed hasVerifiedVideoABI", digest)
		}
		for _, recipe := range validRecipes {
			if !identity.supportsRecipe(recipe) {
				t.Fatalf("verified archive %q rejected valid recipe %q", digest, recipe)
			}
		}
		for _, recipe := range invalidRecipes {
			if identity.supportsRecipe(recipe) {
				t.Fatalf("verified archive %q admitted invalid recipe %q", digest, recipe)
			}
		}
	}
	for _, unpinned := range []videoPackageIdentity{
		{Name: "missing-digest"},
		{Name: "unknown-digest", ArchiveSHA256: "0000000000000000000000000000000000000000000000000000000000000000"},
		{Name: "family-only", SupportedModelFamilies: []string{"minimax-h3", "hyperflow-h3-flash", "wan22-ti2v-5b"}},
	} {
		if unpinned.hasVerifiedVideoABI() {
			t.Fatalf("unpinned package %+v passed hasVerifiedVideoABI", unpinned)
		}
		for _, recipe := range validRecipes {
			if unpinned.supportsRecipe(recipe) {
				t.Fatalf("unpinned package %+v admitted recipe %q", unpinned, recipe)
			}
		}
	}

	// Verify GenerateVideo also gates strictly on verified archive SHA-256 without a static recipe name allowlist.
	engine := &fakeVideoEngine{candidate: candidateForVideoTest(32, 32, 5, true)}
	server := &Server{driver: &fakeBackendDriver{}, videoEngine: engine, videoPackage: videoPackageIdentity{Name: "unpinned", ArchiveSHA256: "deadbeef"}, videoLoaded: true}
	address, stop := startVideoTestServer(t, server)
	defer stop()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := GenerateVideo(ctx, validVideoGenerateRequest(address)); VideoErrorKindOf(err) != VideoErrorEngineIncompatible {
		t.Fatalf("GenerateVideo on unpinned archive = %v, want engine_incompatible", err)
	}
}

func TestManagedVideoRejectsOldABIEvenWithFamilyAndRetiredOverride(t *testing.T) {
	t.Setenv("NIMI_VIDEO_FFI_ALLOW_UNPINNED", "1")
	engine := &fakeVideoEngine{}
	server := &Server{driver: &fakeBackendDriver{}, videoEngine: engine, videoPackage: videoPackageIdentity{Name: "old-package", SupportedModelFamilies: []string{"minimax-h3"}, ArchiveSHA256: "retired-archive"}}
	address, stop := startVideoTestServer(t, server)
	defer stop()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := LoadVideoModel(ctx, validVideoModelRequest(address)); VideoErrorKindOf(err) != VideoErrorEngineIncompatible {
		t.Fatalf("stale ABI load: %v", err)
	}
	engine.mu.Lock()
	defer engine.mu.Unlock()
	if engine.loads != 0 {
		t.Fatal("stale native ABI reached the engine")
	}
}

func TestManagedVideoRejectsBadFrameAndAudioPostconditions(t *testing.T) {
	for _, tc := range []struct {
		name      string
		candidate VideoCandidate
	}{
		{name: "bad frame shape", candidate: candidateForVideoTest(32, 32, 5, false)},
		{name: "empty audio", candidate: func() VideoCandidate {
			value := candidateForVideoTest(32, 32, 5, true)
			value.Audio.PCMSamples = nil
			return value
		}()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			engine := &fakeVideoEngine{candidate: tc.candidate}
			server := &Server{driver: &fakeBackendDriver{}, videoEngine: engine, videoPackage: h3VideoPackageIdentity()}
			address, stop := startVideoTestServer(t, server)
			defer stop()
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if _, err := LoadVideoModel(ctx, validVideoModelRequest(address)); err != nil {
				t.Fatalf("LoadVideoModel: %v", err)
			}
			_, err := GenerateVideo(ctx, validVideoGenerateRequest(address))
			if VideoErrorKindOf(err) != VideoErrorPostcondition {
				t.Fatalf("postcondition error = %v", err)
			}
		})
	}
}

func TestManagedVideoCancelReachesEngineAndWaitsForGenerateExit(t *testing.T) {
	engine := &fakeVideoEngine{
		started:     make(chan struct{}),
		release:     make(chan struct{}),
		generateErr: videoError(VideoErrorCanceled, errors.New("canceled by test")),
	}
	server := &Server{driver: &fakeBackendDriver{}, videoEngine: engine, videoPackage: h3VideoPackageIdentity()}
	address, stop := startVideoTestServer(t, server)
	defer stop()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := LoadVideoModel(ctx, validVideoModelRequest(address)); err != nil {
		t.Fatalf("LoadVideoModel: %v", err)
	}
	generateDone := make(chan error, 1)
	go func() {
		_, err := GenerateVideo(ctx, validVideoGenerateRequest(address))
		generateDone <- err
	}()
	select {
	case <-engine.started:
	case <-time.After(2 * time.Second):
		t.Fatal("video generation did not start")
	}
	if err := CancelVideo(ctx, address); err != nil {
		t.Fatalf("CancelVideo: %v", err)
	}
	engine.mu.Lock()
	cancels := engine.cancels
	engine.mu.Unlock()
	if cancels == 0 {
		t.Fatal("sd_cancel_generation seam was not called")
	}
	select {
	case err := <-generateDone:
		if VideoErrorKindOf(err) != VideoErrorCanceled {
			t.Fatalf("generate cancellation error = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("GenerateVideo remained active after CancelVideo returned")
	}
}

func TestStableDiffusionVideoFFIMapsPortableRecipeIntoPinnedParameters(t *testing.T) {
	model := validVideoModelRequest("")
	model.CFGScale = 2.5
	model.FlowShift = 8
	model.SampleMethod = "euler"
	model.Scheduler = "karras"
	model.DiffusionFlashAttention = false
	model.OffloadToCPU = false
	model.RNG = "cuda"
	if err := validateVideoModelRecipe(model); err != nil {
		t.Fatalf("validate recipe: %v", err)
	}
	ctxParams := sdCtxParams{}
	if err := applyVideoContextRecipe(&ctxParams, model); err != nil {
		t.Fatalf("apply context recipe: %v", err)
	}
	if ctxParams.DiffusionFlashAttention != 0 || ctxParams.RNGType != sdCUDARNG || ctxParams.SamplerRNGType != sdCUDARNG || videoParamsBackendSpec(model.OffloadToCPU) != "" {
		t.Fatalf("context recipe = %#v backend=%q", ctxParams, videoParamsBackendSpec(model.OffloadToCPU))
	}
	if videoParamsBackendSpec(true) != "*=cpu" {
		t.Fatalf("CPU offload backend = %q", videoParamsBackendSpec(true))
	}
	videoParams := sdVideoGenParams{}
	converted := make([]string, 0, 2)
	convert := func(label, value string, count int32) (int32, bool, error) {
		converted = append(converted, label+":"+value)
		if count <= 0 {
			t.Fatalf("%s count = %d", label, count)
		}
		if label == "sample method" {
			return 4, true, nil
		}
		return 6, true, nil
	}
	if err := applyVideoGenerateRecipe(&videoParams, model, convert); err != nil {
		t.Fatalf("apply generation recipe: %v", err)
	}
	if videoParams.SampleParams.Guidance.TextCFG != 2.5 || videoParams.SampleParams.FlowShift != 8 || videoParams.SampleParams.SampleMethod != 4 || videoParams.SampleParams.Scheduler != 6 {
		t.Fatalf("generation recipe = %#v", videoParams.SampleParams)
	}
	if len(converted) != 2 || converted[0] != "sample method:euler" || converted[1] != "scheduler:karras" {
		t.Fatalf("converter calls = %#v", converted)
	}
}

func TestManagedVideoRecipeRejectsIllegalValues(t *testing.T) {
	for name, mutate := range map[string]func(*VideoModelRequest){
		"empty-recipe":     func(request *VideoModelRequest) { request.RecipeID = "" },
		"bad-recipe":       func(request *VideoModelRequest) { request.RecipeID = "bad/recipe" },
		"bad-conditioning": func(request *VideoModelRequest) { request.ConditioningMode = "invalid-mode" },
		"silent-with-avae": func(request *VideoModelRequest) {
			request.RecipeID = "sdcpp.video.generic"
			request.ConditioningMode = "wan22-text"
			request.SampleSteps = 20
		},
		"av-missing-avae": func(request *VideoModelRequest) {
			request.RecipeID = "sdcpp.video.generic"
			request.ConditioningMode = "fl2va-t2va"
			request.AudioVAEPath = ""
		},
		"hyperflow-steps": func(request *VideoModelRequest) {
			request.RecipeID = "hyperflow-h3-flash"
			request.SampleSteps = 8
			request.SampleMethod = "euler"
		},
		"cfg":       func(request *VideoModelRequest) { request.CFGScale = 31 },
		"flow":      func(request *VideoModelRequest) { request.FlowShift = -1 },
		"sample":    func(request *VideoModelRequest) { request.SampleMethod = "bad token" },
		"scheduler": func(request *VideoModelRequest) { request.Scheduler = " bad" },
		"rng":       func(request *VideoModelRequest) { request.RNG = "other" },
	} {
		t.Run(name, func(t *testing.T) {
			request := validVideoModelRequest("")
			mutate(&request)
			if err := validateVideoModelRecipe(request); VideoErrorKindOf(err) != VideoErrorLoad {
				t.Fatalf("error = %v kind=%q", err, VideoErrorKindOf(err))
			}
		})
	}
}

func TestStableDiffusionVideoFFILayoutMatchesPinnedHeader(t *testing.T) {
	if got := unsafe.Sizeof(sdCtxParams{}); got != 336 {
		t.Fatalf("sizeof(sd_ctx_params_t) = %d", got)
	}
	if got := unsafe.Sizeof(sdVideoGenParams{}); got != 592 {
		t.Fatalf("sizeof(sd_vid_gen_params_t) = %d", got)
	}
	if got := unsafe.Sizeof(sdImage{}); got != 24 {
		t.Fatalf("sizeof(sd_image_t) = %d", got)
	}
	if got := unsafe.Sizeof(sdAudio{}); got != 24 {
		t.Fatalf("sizeof(sd_audio_t) = %d", got)
	}
	result := sdVideoGenerationResult{}
	if unsafe.Sizeof(result) != 40 || unsafe.Offsetof(result.Frames) != 0 || unsafe.Offsetof(result.FrameCount) != 8 || unsafe.Offsetof(result.Audio) != 16 || unsafe.Offsetof(result.FPS) != 24 || unsafe.Offsetof(result.GenerationInfo) != 32 {
		t.Fatal("sd_video_generation_result_t does not match the pinned x64 header")
	}
	ctx := sdCtxParams{}
	for name, got := range map[string]uintptr{
		"llm_path": unsafe.Offsetof(ctx.LLMPath), "diffusion_model_path": unsafe.Offsetof(ctx.DiffusionModelPath),
		"vae_path": unsafe.Offsetof(ctx.VAEPath), "audio_vae_path": unsafe.Offsetof(ctx.AudioVAEPath),
		"rng_type": unsafe.Offsetof(ctx.RNGType), "diffusion_flash_attn": unsafe.Offsetof(ctx.DiffusionFlashAttention),
		"params_backend":     unsafe.Offsetof(ctx.ParamsBackend),
		"audio_encoder_path": unsafe.Offsetof(ctx.AudioEncoderPath), "conditioning_cache_size": unsafe.Offsetof(ctx.ConditioningCacheSize),
		"batched_cfg": unsafe.Offsetof(ctx.BatchedCFG), "flash_attn_mode": unsafe.Offsetof(ctx.FlashAttentionMode), "conv_direct_mode": unsafe.Offsetof(ctx.ConvDirectMode),
	} {
		want := map[string]uintptr{"llm_path": 40, "diffusion_model_path": 56, "vae_path": 88, "audio_vae_path": 96, "rng_type": 192, "diffusion_flash_attn": 210, "params_backend": 248, "audio_encoder_path": 104, "conditioning_cache_size": 316, "batched_cfg": 289, "flash_attn_mode": 320, "conv_direct_mode": 328}[name]
		if got != want {
			t.Fatalf("offsetof(sd_ctx_params_t.%s) = %d, want %d", name, got, want)
		}
	}
	video := sdVideoGenParams{}
	for name, got := range map[string]uintptr{
		"prompt": unsafe.Offsetof(video.Prompt), "init_image": unsafe.Offsetof(video.InitImage), "ref_images": unsafe.Offsetof(video.RefImages),
		"width": unsafe.Offsetof(video.Width), "sample_params": unsafe.Offsetof(video.SampleParams), "seed": unsafe.Offsetof(video.Seed),
		"video_frames": unsafe.Offsetof(video.VideoFrames), "vae_tiling_params": unsafe.Offsetof(video.VAETilingParams),
		"cache": unsafe.Offsetof(video.Cache), "hires": unsafe.Offsetof(video.Hires), "circular_x": unsafe.Offsetof(video.CircularX),
		"image_preprocess": unsafe.Offsetof(video.ImagePreprocessRules), "ref_image_args": unsafe.Offsetof(video.RefImageArgs),
	} {
		want := map[string]uintptr{"prompt": 16, "init_image": 40, "ref_images": 88, "width": 148, "sample_params": 160, "seed": 360, "video_frames": 368, "vae_tiling_params": 384, "cache": 416, "hires": 512, "circular_x": 568, "image_preprocess": 576, "ref_image_args": 584}[name]
		if got != want {
			t.Fatalf("offsetof(sd_vid_gen_params_t.%s) = %d, want %d", name, got, want)
		}
	}
}

func startVideoTestServer(t *testing.T, server *Server) (string, func()) {
	t.Helper()
	if err := ensureVideoDescriptors(); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	grpcServer := grpc.NewServer(grpc.MaxRecvMsgSize(managedVideoMaxMessageBytes), grpc.MaxSendMsgSize(managedVideoMaxMessageBytes), grpc.UnknownServiceHandler(server.handleUnknownMethod))
	go func() { _ = grpcServer.Serve(listener) }()
	return listener.Addr().String(), func() {
		grpcServer.Stop()
		_ = listener.Close()
	}
}

func h3VideoPackageIdentity() videoPackageIdentity {
	return videoPackageIdentity{Name: "master-1147-3b0426f", SupportedModelFamilies: []string{"minimax-h3"}, ArchiveSHA256: stableDiffusionVideoArchiveSHA256}
}

func validVideoModelRequest(address string) VideoModelRequest {
	return VideoModelRequest{
		BackendAddress: address, ProcessKey: "process-key", RecipeID: "minimax-h3", DiffusionPath: `D:\models\fl2va.gguf`,
		EncoderPath: `D:\models\encoder.gguf`, VideoVAEPath: `D:\models\video.safetensors`, AudioVAEPath: `D:\models\audio.safetensors`, ConditioningMode: "fl2va-t2va",
		CFGScale: 1, FlowShift: 12, DiffusionFlashAttention: true, OffloadToCPU: true, RNG: "cpu",
	}
}

func validVideoGenerateRequest(address string) VideoGenerateRequest {
	return VideoGenerateRequest{BackendAddress: address, AudioRequired: true, Width: 32, Height: 32, FrameCount: 5, FPS: 24, Seed: 7, Prompt: "cat"}
}

func TestWan22VideoPostconditionDoesNotRequireH3Audio(t *testing.T) {
	request := validVideoGenerateRequest("")
	request.AudioRequired = false
	candidate := candidateForVideoTest(request.Width, request.Height, request.FrameCount, true)
	candidate.Audio = VideoAudio{}
	if err := validateVideoCandidate(request, candidate); err != nil {
		t.Fatal(err)
	}
	request.AudioRequired = true
	if err := validateVideoCandidate(request, candidate); err == nil {
		t.Fatal("missing H3 audio accepted")
	}
	request.AudioRequired = false
	candidate.Audio = VideoAudio{PCMSamples: []float32{0, 0}, Channels: 2, SampleRate: 32000}
	if err := validateVideoCandidate(request, candidate); err == nil {
		t.Fatal("Wan audio invented")
	}
}

func candidateForVideoTest(width, height, frames int, validShape bool) VideoCandidate {
	candidate := VideoCandidate{FrameCount: frames, FPS: 24, Audio: VideoAudio{PCMSamples: []float32{0.1, -0.1}, Channels: 2, SampleRate: 32000}}
	byteCount := width * height * 3
	if !validShape {
		byteCount--
	}
	for index := 0; index < frames; index++ {
		candidate.Frames = append(candidate.Frames, VideoFrame{RGBBytes: make([]byte, byteCount), Width: width, Height: height})
	}
	return candidate
}
