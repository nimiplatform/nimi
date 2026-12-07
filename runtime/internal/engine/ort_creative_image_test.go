package engine

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestONNXCreativeImageModels(t *testing.T) {
	executable := os.Getenv("NIMI_LIVE_ORT_EXECUTABLE")
	if executable == "" {
		t.Skip("requires the Runtime binary, pinned ORT library and model fixtures")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	pkg, err := ONNXRuntimePackageForPlatform(runtime.GOOS + "/" + runtime.GOARCH)
	if err != nil {
		t.Fatal(err)
	}
	library := os.Getenv("NIMI_LIVE_ORT_LIBRARY")
	client, err := startManagedORTWorker(ctx, executable, nil, os.Environ(), &capabilitydriver.ONNXRuntimeInvocationPlan{
		PackageRoot: filepath.Dir(library), LibraryPath: library, LibrarySHA256: pkg.ExpectedFileSHA256[pkg.LibraryName], ArchiveSHA256: pkg.ArchiveSHA256,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()
	model := func(key, digest string) string {
		t.Helper()
		p := os.Getenv(key)
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if fmt.Sprintf("%x", sha256.Sum256(b)) != digest {
			t.Fatalf("wrong model for %s", key)
		}
		return p
	}
	normalPath := model("NIMI_LIVE_NORMAL_MODEL", "3a2ababc5fa652b19040a0f3d639b71826368e52ad805cf70ffb0e7c96a54d67")
	palmPath := model("NIMI_LIVE_PALM_MODEL", "78ff51c38496b7fc8b8ebdb6cc8c1abb02fa6c38427c6848254cdaba57fcce7c")
	handPath := model("NIMI_LIVE_HAND_MODEL", "db0898ae717b76b075d9bf563af315b29562e11f8df5027a1ef07b02bef6d81c")
	t.Run("normal map alignment and conventions", func(t *testing.T) {
		src := image.NewNRGBA(image.Rect(0, 0, 257, 195))
		for y := range src.Bounds().Dy() {
			for x := range src.Bounds().Dx() {
				src.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: uint8(x ^ y), A: uint8(32 + (x % 220))})
			}
		}
		generate := func(convention runtimev1.NormalMapConvention) image.Image {
			t.Helper()
			out, err := inferMaterialNormals(ctx, client, normalPath, src, &runtimev1.NormalMapScenarioSpec{Convention: convention})
			if err != nil {
				t.Fatal(err)
			}
			im, err := png.Decode(bytes.NewReader(out))
			if err != nil {
				t.Fatal(err)
			}
			return im
		}
		gl, dx := generate(runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_OPENGL), generate(runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_DIRECTX)
		if gl.Bounds() != src.Bounds() || dx.Bounds() != src.Bounds() {
			t.Fatal("normal map lost source geometry")
		}
		varied := false
		for y := range src.Bounds().Dy() {
			for x := range src.Bounds().Dx() {
				g := color.NRGBAModel.Convert(gl.At(x, y)).(color.NRGBA)
				d := color.NRGBAModel.Convert(dx.At(x, y)).(color.NRGBA)
				if g.A != src.NRGBAAt(x, y).A || d.A != g.A || g.R != d.R || g.B != d.B || math.Abs(float64(g.G)+float64(d.G)-255) > 1 {
					t.Fatalf("convention or alpha mismatch at %d,%d", x, y)
				}
				v := func(c uint8) float64 { return float64(c)/127.5 - 1 }
				length := math.Sqrt(v(g.R)*v(g.R) + v(g.G)*v(g.G) + v(g.B)*v(g.B))
				if math.Abs(1-length) > .008 {
					t.Fatalf("invalid encoded unit normal %v", length)
				}
				varied = varied || g.G < 116 || g.G > 140
			}
		}
		if !varied {
			t.Fatal("normal map lacks texture response")
		}
	})
	t.Run("material photograph strength", func(t *testing.T) {
		path := os.Getenv("NIMI_LIVE_NORMAL_IMAGE")
		if path == "" {
			t.Skip("requires a material photograph")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		src, err := visionRaster(ctx, data)
		if err != nil {
			t.Fatal(err)
		}
		var slopes []float64
		for _, strength := range []float32{0.5, 1.5} {
			out, err := inferMaterialNormals(ctx, client, normalPath, src, &runtimev1.NormalMapScenarioSpec{
				Convention: runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_OPENGL, Strength: &strength,
			})
			if err != nil {
				t.Fatal(err)
			}
			normals, err := png.Decode(bytes.NewReader(out))
			if err != nil || normals.Bounds() != src.Bounds() {
				t.Fatalf("material photograph dimensions: %v", err)
			}
			var slope float64
			for y := range src.Bounds().Dy() {
				for x := range src.Bounds().Dx() {
					c := color.NRGBAModel.Convert(normals.At(x, y)).(color.NRGBA)
					slope += math.Hypot(float64(c.R)-127.5, float64(c.G)-127.5)
				}
			}
			slopes = append(slopes, slope)
		}
		if slopes[1] <= slopes[0] {
			t.Fatal("larger strength should increase the texture's tangential response")
		}
		t.Logf("normal map %dx%d; tangent response %.0f -> %.0f", src.Bounds().Dx(), src.Bounds().Dy(), slopes[0], slopes[1])
	})
	t.Run("anatomical landmarks and negative observation", func(t *testing.T) {
		data, err := os.ReadFile(os.Getenv("NIMI_LIVE_HAND_IMAGE"))
		if err != nil {
			t.Fatal(err)
		}
		raster, err := visionRaster(ctx, data)
		if err != nil {
			t.Fatal(err)
		}
		got, err := inferHandLandmarks(ctx, client, palmPath, handPath, raster, "sample")
		if err != nil {
			t.Fatal(err)
		}
		if got.ImageArtifactId != "sample" || len(got.Hands) == 0 || got.Width != uint32(raster.Bounds().Dx()) || got.Height != uint32(raster.Bounds().Dy()) {
			t.Fatalf("missing hand observation (%d hands)", len(got.Hands))
		}
		for _, h := range got.Hands {
			if len(h.Joints) != 21 {
				t.Fatal("incomplete landmark set")
			}
			if math.Hypot(float64(h.Joints[0].X-h.Joints[12].X), float64(h.Joints[0].Y-h.Joints[12].Y)) < 1 {
				t.Fatal("empty landmark geometry")
			}
		}
		t.Logf("hand image %dx%d: %d complete 21-joint skeletons", got.Width, got.Height, len(got.Hands))
		empty, err := inferHandLandmarks(ctx, client, palmPath, handPath, image.NewNRGBA(image.Rect(0, 0, 64, 64)), "blank")
		if err != nil || len(empty.GetHands()) != 0 {
			t.Fatalf("blank input: %v, %v", empty, err)
		}
	})
}
