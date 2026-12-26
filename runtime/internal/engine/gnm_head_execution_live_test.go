package engine

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	"image/draw"
	"image/png"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

// The optional live tests prepare and verify the frozen profile in a private
// test directory. They never alter an installed profile or model bundle.
func prepareGNMLive(t *testing.T, consumer, plane, slotID, slotPath string) (*VisionExecutionHost, []capabilitydriver.InvocationExactBinding, []capabilitydriver.InvocationExactDependencySource, string) {
	t.Helper()
	models := os.Getenv("NIMI_GNM_TEST_MODELS")
	uv, python := os.Getenv("NIMI_GNM_TEST_UV"), os.Getenv("NIMI_GNM_TEST_PYTHON")
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" || models == "" || uv == "" || python == "" {
		t.Skip("requires Windows x64, GNM model files, uv and Python 3.12.15")
	}
	root := t.TempDir()
	manager, err := NewManager(slog.Default(), ManagedRoots{Environments: filepath.Join(root, "environments"), Dependencies: filepath.Join(root, "dependencies")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	work := filepath.Join(root, "work")
	manager.SetRuntimeWorkRoot(work)
	identity, err := ResolvePythonDependencyProfileIdentity(consumer, "windows/amd64", plane)
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(root, identity.ProfileDigest)
	cache := filepath.Join(root, "cache")
	ctx := t.Context()
	if _, err := materializePythonDependencyProfile(ctx, runCommandOutput, uv, python, consumer, identity, profile, cache); err != nil {
		t.Fatal(err)
	}
	t.Setenv("UV_OFFLINE", "1")
	if _, err := verifyPythonDependencyProfile(ctx, runCommandOutput, profile, cache, uv, consumer, identity, true); err != nil {
		t.Fatal(err)
	}
	t.Log("verified prepared profile offline", consumer, identity.ProfileDigest)
	var bindings []capabilitydriver.InvocationExactBinding
	for _, slot := range []struct{ id, entry string }{
		{"glr", "glr-v4/v4_0/tflite/glr_head_small/model.tflite"},
		{"gmr", "gmr-v4/v4_0/tflite/gmr_head/model.tflite"},
		{"head", "gnm-v4/v4_0/gnm_head.npz"},
		{slotID, slotPath},
	} {
		entry := filepath.Join(models, slot.entry)
		hash, err := hashInvocationContentFileContext(ctx, entry)
		if err != nil {
			t.Fatal(err)
		}
		b := capabilitydriver.InvocationExactBinding{RequirementID: slot.id, ModelAssetID: slot.id, AbsolutePath: entry, EntrySHA256: hash, VerifiedContentID: "sha256:" + hash}
		if filepath.Ext(entry) == ".tflite" {
			b.BundleDir = filepath.Dir(entry)
			files, err := os.ReadDir(b.BundleDir)
			if err != nil {
				t.Fatal(err)
			}
			bundle := sha256.New()
			for _, file := range files {
				h, err := hashInvocationContentFileContext(ctx, filepath.Join(b.BundleDir, file.Name()))
				if err != nil {
					t.Fatal(err)
				}
				bits, err := hex.DecodeString(h)
				if err != nil {
					t.Fatal(err)
				}
				bundle.Write(bits)
				b.DeclaredFiles = append(b.DeclaredFiles, file.Name())
			}
			b.VerifiedContentID = "sha256:" + hex.EncodeToString(bundle.Sum(nil))
		}
		bindings = append(bindings, b)
	}
	deps := []capabilitydriver.InvocationExactDependencySource{{
		DependencyFamily: "python.package-set", ConsumerScope: consumer, CanonicalRoot: profile,
		SelectedSourceRecordID: "prepared", Version: identity.ProfileDigest,
		Hashes: map[string]string{"profile_digest": identity.ProfileDigest, "driver_bundle_sha256": identity.DriverBundleDigest},
	}}
	host := NewVisionExecutionHost(manager)
	return host, bindings, deps, work
}

func TestGNMHeadManagedPortrait(t *testing.T) {
	imagePath := os.Getenv("NIMI_GNM_TEST_IMAGE")
	if imagePath == "" {
		t.Skip("requires one portrait")
	}
	host, bindings, deps, work := prepareGNMLive(t, GNMHeadConsumerID, "cpu", "openxr_head", "gnm-v4/v4_0/gnm_openxr_head.npz")
	ctx := t.Context()
	planFor := func(data []byte) *capabilitydriver.GNMHeadPlan {
		p, err := (capabilitydriver.GNMHeadDriver{}).Plan(capabilitydriver.GNMHeadRecipeID, "windows/amd64", "portrait", data, http.DetectContentType(data), bindings, deps)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	data, err := os.ReadFile(imagePath)
	if err != nil {
		t.Fatal(err)
	}
	plan := planFor(data)
	// Cancel a real invocation and verify that the shared lease can be reused.
	cancelCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	_, err = host.ExecuteGNMHead(cancelCtx, plan, func() error {
		time.AfterFunc(5*time.Second, cancel)
		return nil
	})
	var failure *localexecution.ExecutionError
	if !errors.Is(err, context.Canceled) || !errors.As(err, &failure) || !failure.ProcessExitConfirmed {
		t.Fatalf("worker cancellation: %v", err)
	}
	if entries, err := os.ReadDir(work); err != nil || len(entries) != 0 {
		t.Fatalf("unreleased workspace: %v %v", entries, err)
	}
	t.Log("confirmed worker tree exit and workspace removal after cancellation")
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	size := img.Bounds().Size()
	canvas := image.NewRGBA(image.Rect(0, 0, size.X*2, size.Y))
	for _, want := range []runtimev1.ReasonCode{runtimev1.ReasonCode_AI_FACE_TARGET_MISSING, runtimev1.ReasonCode_AI_FACE_TARGET_AMBIGUOUS} {
		if want == runtimev1.ReasonCode_AI_FACE_TARGET_AMBIGUOUS {
			for _, dx := range []int{0, size.X} {
				draw.Draw(canvas, img.Bounds().Add(image.Pt(dx, 0)), img, img.Bounds().Min, draw.Src)
			}
		}
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, canvas); err != nil {
			t.Fatal(err)
		}
		_, err := host.ExecuteGNMHead(ctx, planFor(encoded.Bytes()), nil)
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != want {
			t.Fatalf("expected %v, got %v", want, err)
		}
		t.Log("observed", want)
	}
	started := time.Now()
	output, err := host.ExecuteGNMHead(ctx, plan, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("portrait completed in %v, %d bytes, sha256 %x", time.Since(started), len(output), sha256.Sum256(output))
	if entries, err := os.ReadDir(work); err != nil || len(entries) != 0 {
		t.Fatalf("unreleased workspace: %v %v", entries, err)
	}
}

func TestGNMTrackManagedVideo(t *testing.T) {
	videoPath := os.Getenv("NIMI_GNM_TEST_VIDEO")
	if videoPath == "" {
		t.Skip("requires a single-person H.264 video")
	}
	host, bindings, deps, work := prepareGNMLive(t, GNMTrackConsumerID, "cuda", "mapper", "gnm-expression-mapper-v4/v4_0/tflite/gnm_head_pca_to_openxr/model.tflite")
	source, err := os.ReadFile(videoPath)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := (capabilitydriver.GNMTrackDriver{}).Plan(capabilitydriver.GNMTrackRecipeID, "windows/amd64", "performance", source, bindings, deps)
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	result, err := host.ExecuteGNMTrack(t.Context(), plan, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("performance completed in %v: %d/%d tracked, %d ms, %d bytes", time.Since(started), result.TrackedCount, result.FrameCount, result.DurationMs, len(result.JSON))
	if result.FrameCount == 0 || result.TrackedCount == 0 || result.DurationMs == 0 || len(result.JSON) == 0 {
		t.Fatal("missing motion")
	}
	if entries, err := os.ReadDir(work); err != nil || len(entries) != 0 {
		t.Fatalf("unreleased workspace: %v %v", entries, err)
	}
}
