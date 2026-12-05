//go:build (windows && amd64) || (darwin && arm64 && cgo)

package managedimagebackend

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"

	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

func cStringPtr(text string) (*byte, []byte) {
	buf := append([]byte(text), 0)
	return &buf[0], buf
}

func validOpaqueVideoModelForTest(t *testing.T) VideoModelRequest {
	t.Helper()
	dir := t.TempDir()
	writeFile := func(name string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("stub"), 0o600); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
		return path
	}
	return VideoModelRequest{
		ProcessKey:       "proc-wan",
		RecipeID:         "wan22-ti2v-5b",
		ConditioningMode: "wan22-text",
		DiffusionPath:    writeFile("diffusion.gguf"),
		EncoderPath:      writeFile("encoder.gguf"),
		VideoVAEPath:     writeFile("vae.gguf"),
		SampleSteps:      20,
		CFGScale:         5.0,
		FlowShift:        5.0,
		SampleMethod:     "euler",
		Scheduler:        "karras",
		RNG:              "cuda",
	}
}

func TestOpaqueVideoCancellationBeforeNativeStart(t *testing.T) {
	for _, phase := range []string{"options", "native entry"} {
		t.Run(phase, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			engine := &opaqueVideoEngine{ctx: 1, model: VideoModelRequest{RecipeID: "wan22-ti2v-5b", ConditioningMode: "wan22-text"}}
			running, interrupted := false, false
			engine.api = sdVideoAPI{
				videoOpts: func() uintptr { return 1 },
				freeOpts:  func(uintptr) {},
				setString: func(uintptr, string, string) int32 {
					if phase == "options" {
						cancel()
					}
					return 0
				},
				setInt:      func(uintptr, string, int64) int32 { return 0 },
				setFloat:    func(uintptr, string, float64) int32 { return 0 },
				setProgress: func(uintptr, uintptr, uintptr) {},
				cancel: func(uintptr, int32) {
					interrupted = running
				},
				generate: func(uintptr, uintptr, *uintptr) int32 {
					if phase == "options" {
						t.Fatal("entered native inference after cancellation during option setup")
					}
					cancel()
					_ = engine.Cancel() // 1147 ignores this call until native execution starts.
					running = true
					engine.reportProgress(&sdGenerationProgress{}, 0)
					if !interrupted {
						t.Fatal("the first native event missed the pending cancellation")
					}
					return 10
				},
			}
			if _, err := engine.Generate(ctx, VideoGenerateRequest{}, nil); VideoErrorKindOf(err) != VideoErrorCanceled {
				t.Fatalf("early cancellation returned %v", err)
			}
		})
	}
}

func TestOpaqueVideoLoadOOMCaptureAndNilSafeDetail(t *testing.T) {
	for _, tc := range []struct {
		name       string
		lastError  func() string
		wantDetail string
	}{
		{
			name:       "preserves native lastError detail",
			lastError:  func() string { return "ggml_backend_cuda_buffer_type_alloc_buffer failed" },
			wantDetail: "ggml_backend_cuda_buffer_type_alloc_buffer failed",
		},
		{
			name:       "nil-safe when lastError is nil",
			lastError:  nil,
			wantDetail: "",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := validOpaqueVideoModelForTest(t)
			var logRegistrations []uintptr
			var engine *opaqueVideoEngine
			engine = &opaqueVideoEngine{
				open: func(api *sdVideoAPI) (func(), error) {
					*api = sdVideoAPI{
						lastError:   tc.lastError,
						contextOpts: func() uintptr { return 1 },
						freeOpts:    func(uintptr) {},
						setString:   func(uintptr, string, string) int32 { return 0 },
						setBool:     func(uintptr, string, bool) int32 { return 0 },
						setLog: func(cb, _ uintptr) {
							logRegistrations = append(logRegistrations, cb)
						},
						createCtx: func(uintptr, *uintptr) int32 {
							msg, keep := cStringPtr("CUDA_ERROR_OUT_OF_MEMORY while loading diffusion weights")
							defer func() { _ = keep }()
							engine.reportLog(3, msg, 0)
							return 1
						},
					}
					return func() {}, nil
				},
			}
			_, err := engine.Load(model)
			if err == nil {
				t.Fatal("expected Load OOM error, got nil")
			}
			if VideoErrorKindOf(err) != VideoErrorLoad {
				t.Fatalf("Load OOM error kind = %q, want %q", VideoErrorKindOf(err), VideoErrorLoad)
			}
			if !strings.Contains(err.Error(), "video model load ran out of memory") {
				t.Fatalf("Load OOM error = %q, want summary", err.Error())
			}
			if !localexecution.IsMemoryAllocationFailure(err.Error()) {
				t.Fatalf("Load OOM error %q is not classified as allocation failure", err.Error())
			}
			if tc.wantDetail != "" && !strings.Contains(err.Error(), tc.wantDetail) {
				t.Fatalf("Load OOM error = %q, missing detail %q", err.Error(), tc.wantDetail)
			}
			if len(logRegistrations) != 2 || logRegistrations[0] == 0 || logRegistrations[1] != 0 {
				t.Fatalf("setLog registrations = %v, want [non-zero, 0]", logRegistrations)
			}
		})
	}
}

func TestOpaqueVideoGenerateOOMRecoveredTilingClearAndCancelPrecedence(t *testing.T) {
	const width, height, frames, fps = 2, 2, 1, 24
	framePixels := make([]byte, width*height*3)

	makeGenerateEngine := func() (*opaqueVideoEngine, *[]uintptr) {
		var logCalls []uintptr
		engine := &opaqueVideoEngine{
			ctx: 1,
			model: VideoModelRequest{
				RecipeID:         "wan22-ti2v-5b",
				ConditioningMode: "wan22-text",
			},
		}
		engine.api = sdVideoAPI{
			lastError:   func() string { return "native execution failed" },
			videoOpts:   func() uintptr { return 1 },
			freeOpts:    func(uintptr) {},
			setString:   func(uintptr, string, string) int32 { return 0 },
			setInt:      func(uintptr, string, int64) int32 { return 0 },
			setFloat:    func(uintptr, string, float64) int32 { return 0 },
			setProgress: func(uintptr, uintptr, uintptr) {},
			setLog: func(cb, _ uintptr) {
				logCalls = append(logCalls, cb)
			},
			cancel:      func(uintptr, int32) {},
			freeResult:  func(uintptr) {},
			resultKind:  func(uintptr) int32 { return 2 },
			imageCount:  func(uintptr) uintptr { return frames },
			resultFPS:   func(uintptr) int32 { return fps },
			imageAt:     func(uintptr, uintptr) uintptr { return 99 },
			resultAudio: func(uintptr) *sdTensorAudio { return nil },
			tensorType:  func(uintptr) int32 { return 1 },
			tensorRank:  func(uintptr) uintptr { return 3 },
			tensorDim: func(_ uintptr, axis uintptr) int64 {
				switch axis {
				case 0:
					return 3
				case 1:
					return width
				case 2:
					return height
				default:
					return 0
				}
			},
			tensorBytes: func(uintptr) uintptr { return uintptr(len(framePixels)) },
			tensorData:  func(uintptr) unsafe.Pointer { return unsafe.Pointer(&framePixels[0]) },
		}
		return engine, &logCalls
	}

	req := VideoGenerateRequest{Width: width, Height: height, FrameCount: frames, FPS: fps}

	t.Run("generate_oom", func(t *testing.T) {
		engine, logCalls := makeGenerateEngine()
		engine.api.generate = func(uintptr, uintptr, *uintptr) int32 {
			msg, keep := cStringPtr("ggml_backend_cuda_buffer_type_alloc_buffer: failed to allocate 4096 MiB")
			defer func() { _ = keep }()
			engine.reportLog(3, msg, 0)
			return 2
		}
		_, err := engine.Generate(t.Context(), req, nil)
		if err == nil {
			t.Fatal("expected Generate OOM error, got nil")
		}
		if VideoErrorKindOf(err) != VideoErrorInference {
			t.Fatalf("Generate OOM error kind = %q, want %q", VideoErrorKindOf(err), VideoErrorInference)
		}
		if !strings.Contains(err.Error(), "video generation ran out of memory") ||
			!strings.Contains(err.Error(), "native execution failed") ||
			!localexecution.IsMemoryAllocationFailure(err.Error()) {
			t.Fatalf("unexpected Generate OOM error: %v", err)
		}
		if len(*logCalls) != 2 || (*logCalls)[0] == 0 || (*logCalls)[1] != 0 {
			t.Fatalf("setLog calls = %v, want [non-zero, 0]", *logCalls)
		}
	})

	t.Run("recovered_tiling_non_oom_and_clear_between_calls", func(t *testing.T) {
		engine, _ := makeGenerateEngine()
		// Call 1: transient OOM warning during VAE tiling, but native call recovers (status=0, result!=0).
		engine.api.generate = func(_ uintptr, _ uintptr, out *uintptr) int32 {
			msg, keep := cStringPtr("cudaMalloc failed, retrying with VAE tiling")
			defer func() { _ = keep }()
			engine.reportLog(2, msg, 0)
			*out = 42
			return 0
		}
		candidate, err := engine.Generate(t.Context(), req, nil)
		if err != nil {
			t.Fatalf("recovered tiling call returned unexpected error: %v", err)
		}
		if candidate.FrameCount != frames {
			t.Fatalf("candidate FrameCount = %d, want %d", candidate.FrameCount, frames)
		}

		// Call 2: fails WITHOUT any OOM log -> previous OOM flag must be cleared!
		engine.api.generate = func(uintptr, uintptr, *uintptr) int32 {
			return 4
		}
		_, err = engine.Generate(t.Context(), req, nil)
		if err == nil {
			t.Fatal("expected generic inference error on call 2")
		}
		if localexecution.IsMemoryAllocationFailure(err.Error()) {
			t.Fatalf("stale OOM flag leaked into call 2 error: %v", err)
		}
	})

	t.Run("cancellation_takes_precedence_over_oom", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		engine, _ := makeGenerateEngine()
		engine.api.generate = func(uintptr, uintptr, *uintptr) int32 {
			msg, keep := cStringPtr("CUDA_ERROR_OUT_OF_MEMORY")
			defer func() { _ = keep }()
			engine.reportLog(3, msg, 0)
			cancel()
			_ = engine.Cancel()
			return 10
		}
		_, err := engine.Generate(ctx, req, nil)
		if VideoErrorKindOf(err) != VideoErrorCanceled {
			t.Fatalf("canceled+OOM returned %v (%q), want canceled", err, VideoErrorKindOf(err))
		}
	})

	t.Run("ignores_low_log_levels_and_nil_and_bounds_cstring", func(t *testing.T) {
		engine, _ := makeGenerateEngine()
		msg, keep := cStringPtr("CUDA_ERROR_OUT_OF_MEMORY")
		defer func() { _ = keep }()
		engine.reportLog(1, msg, 0) // INFO level ignored
		engine.reportLog(3, nil, 0) // nil ignored
		if engine.outOfMemory.Load() {
			t.Fatal("low log level or nil message unexpectedly set outOfMemory")
		}
		longBuf := make([]byte, maxSDLogMessageBytes+64)
		for i := range longBuf {
			longBuf[i] = 'a'
		}
		if got := readCStringBounded(&longBuf[0], maxSDLogMessageBytes); len(got) != maxSDLogMessageBytes {
			t.Fatalf("bounded C string len = %d, want %d", len(got), maxSDLogMessageBytes)
		}
	})
}
