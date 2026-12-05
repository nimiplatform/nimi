package engine

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

func TestDocumentPageProfileRequiresPinnedCPUDependencies(t *testing.T) {
	for _, target := range []string{"windows/amd64", "darwin/arm64"} {
		id, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, target, "cpu")
		if err != nil {
			t.Fatal(err)
		}
		if id.DriverProtocol != capabilitydriver.DocumentProtocol || id.DriverBundleDigest == "" || id.TorchVersion != "" || id.SourceLabel != "document-page-cpu" {
			t.Fatalf("wrong document profile: %+v", id)
		}
		probes, err := pythonDependencyProfileImportProbes(DocumentConsumerID, id)
		if err != nil || !slices.Contains(probes, "tesserocr") || !slices.Contains(probes, "PIL") || !slices.Contains(probes, "numpy") || slices.Contains(probes, "onnxruntime") || slices.Contains(probes, "torch") {
			t.Fatalf("document OCR CPU environment probes invalid: probes=%v err=%v", probes, err)
		}
	}
	if _, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, "windows/amd64", "cuda"); err == nil {
		t.Fatal("unsupported document backend admitted")
	}
	for _, name := range []string{"pyproject.toml", "uv.lock"} {
		raw, err := pythonDependencyProfileInput("document-page-cpu", name)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(raw), "onnxruntime") {
			t.Fatalf("document-page-cpu/%s still references orphaned onnxruntime dependency", name)
		}
	}
}

func TestDocumentPageRejectsModelChangedAfterAdmission(t *testing.T) {
	target := runtime.GOOS + "/" + runtime.GOARCH
	if target != "windows/amd64" && target != "darwin/arm64" {
		t.Skip("document page execution requires a supported host")
	}
	id, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, target, "cpu")
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(t.TempDir(), id.ProfileDigest)
	writePythonDependencyProfileStaticFilesForTest(t, root, DocumentConsumerID, id)
	if err := writePythonDependencyProfileManifest(root, DocumentConsumerID, id); err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(t.TempDir(), "eng.traineddata")
	if err := os.WriteFile(entry, []byte("changed language data"), 0o600); err != nil {
		t.Fatal(err)
	}
	digest := strings.Repeat("a", 64)
	plan := &capabilitydriver.DocumentPlan{Contract: "document.ocr", ProfileRoot: root, ProfileDigest: id.ProfileDigest, DriverDigest: id.DriverBundleDigest,
		Binding: capabilitydriver.InvocationExactBinding{AbsolutePath: entry, EntrySHA256: digest, VerifiedContentID: "sha256:" + digest}}
	host := &DocumentPageHost{}
	_, _, err = host.ExecuteDocumentPage(context.Background(), plan, func() error { return nil })
	if localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("expected OCR model content mismatch before worker launch, got %v", err)
	}

	// Layout ORT path also rejects tampered model bytes before worker spawn.
	ortIdentity, err := ONNXRuntimePackageForPlatform(target)
	if err != nil {
		t.Fatal(err)
	}
	ortRoot := t.TempDir()
	libPath := filepath.Join(ortRoot, ortIdentity.LibraryName)
	if err := os.WriteFile(libPath, []byte("fake-ort-lib"), 0o600); err != nil {
		t.Fatal(err)
	}
	modelPath := filepath.Join(t.TempDir(), "doclayout.onnx")
	if err := os.WriteFile(modelPath, []byte("tampered layout weights"), 0o600); err != nil {
		t.Fatal(err)
	}
	layoutPlan := &capabilitydriver.DocumentPlan{
		Contract:   "document.layout",
		ArtifactID: "page-tampered",
		Image:      encodeSolidPNGForDocumentTest(t, 64, 64, color.NRGBA{R: 255, G: 255, B: 255, A: 255}),
		Width:      64,
		Height:     64,
		Binding: capabilitydriver.InvocationExactBinding{
			RequirementID:     capabilitydriver.DocumentSlot,
			ModelAssetID:      "asset-layout-tampered",
			AbsolutePath:      modelPath,
			BundleDir:         filepath.Dir(modelPath),
			DeclaredFiles:     []string{"doclayout.onnx"},
			EntrySHA256:       digest,
			VerifiedContentID: "sha256:" + digest,
		},
		ORT: &capabilitydriver.ONNXRuntimeInvocationPlan{
			PackageVersion:         ONNXRuntimePackageVersion,
			APIVersion:             ONNXRuntimeAPIVersion,
			ConsumerID:             ONNXRuntimeDocumentConsumerID,
			SelectedSourceRecordID: "ort-doc-rec",
			PackageRoot:            ortRoot,
			LibraryPath:            libPath,
			ArchiveSHA256:          ortIdentity.ArchiveSHA256,
			LibrarySHA256:          ortIdentity.ExpectedFileSHA256[ortIdentity.LibraryName],
			ModelPath:              modelPath,
		},
	}
	if installed := ortworker.BundledORTLibraryPath(); installed != "" {
		layoutPlan.ORT.PackageRoot = filepath.Dir(installed)
		layoutPlan.ORT.LibraryPath = installed
	}
	_, _, err = host.ExecuteDocumentPage(context.Background(), layoutPlan, func() error { return nil })
	if localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("expected layout model content mismatch before worker launch, got %v", err)
	}
}

func TestDocumentLayoutTransposeRespectsBoundsMinAndEXIF(t *testing.T) {
	// Create a 3x2 subimage with non-zero Bounds().Min = (4, 6).
	backing := image.NewNRGBA(image.Rect(0, 0, 12, 12))
	// Fill (4+sx, 6+sy) for sx in 0..2, sy in 0..1 with distinct R=sx+1, G=sy+1.
	for sy := 0; sy < 2; sy++ {
		for sx := 0; sx < 3; sx++ {
			backing.SetNRGBA(4+sx, 6+sy, color.NRGBA{R: uint8(sx + 1), G: uint8(sy + 1), B: 99, A: 255})
		}
	}
	sub := backing.SubImage(image.Rect(4, 6, 7, 8))

	// Orientation 1: identity (3x2), (0,0) -> (1,1), (2,1) -> (3,2).
	out1, err := transposeDocumentPageNRGBA(context.Background(), sub, 1)
	if err != nil {
		t.Fatal(err)
	}
	if out1.Bounds() != image.Rect(0, 0, 3, 2) {
		t.Fatalf("orientation 1 bounds = %v, want (0,0)-(3,2)", out1.Bounds())
	}
	if p := out1.NRGBAAt(0, 0); p.R != 1 || p.G != 1 {
		t.Fatalf("orientation 1 (0,0) = %+v, want R=1 G=1", p)
	}
	if p := out1.NRGBAAt(2, 1); p.R != 3 || p.G != 2 {
		t.Fatalf("orientation 1 (2,1) = %+v, want R=3 G=2", p)
	}

	// Orientation 6 (90 deg CW): dimensions swap to 2x3;
	// stored bottom-left (sx=0, sy=1 => R=1, G=2) becomes top-left (x=0, y=0);
	// stored top-left (sx=0, sy=0 => R=1, G=1) becomes top-right (x=1, y=0).
	out6, err := transposeDocumentPageNRGBA(context.Background(), sub, 6)
	if err != nil {
		t.Fatal(err)
	}
	if out6.Bounds() != image.Rect(0, 0, 2, 3) {
		t.Fatalf("orientation 6 bounds = %v, want (0,0)-(2,3)", out6.Bounds())
	}
	if p := out6.NRGBAAt(0, 0); p.R != 1 || p.G != 2 {
		t.Fatalf("orientation 6 (0,0) = %+v, want R=1 G=2", p)
	}
	if p := out6.NRGBAAt(1, 0); p.R != 1 || p.G != 1 {
		t.Fatalf("orientation 6 (1,0) = %+v, want R=1 G=1", p)
	}
	if p := out6.NRGBAAt(1, 2); p.R != 3 || p.G != 1 {
		t.Fatalf("orientation 6 (1,2) = %+v, want R=3 G=1", p)
	}

	// Orientation 8 (270 deg CW / 90 deg CCW): dimensions swap to 2x3;
	// stored top-right (sx=2, sy=0 => R=3, G=1) becomes top-left (x=0, y=0).
	out8, err := transposeDocumentPageNRGBA(context.Background(), sub, 8)
	if err != nil {
		t.Fatal(err)
	}
	if out8.Bounds() != image.Rect(0, 0, 2, 3) {
		t.Fatalf("orientation 8 bounds = %v, want (0,0)-(2,3)", out8.Bounds())
	}
	if p := out8.NRGBAAt(0, 0); p.R != 3 || p.G != 1 {
		t.Fatalf("orientation 8 (0,0) = %+v, want R=3 G=1", p)
	}
	if p := out8.NRGBAAt(0, 2); p.R != 1 || p.G != 1 {
		t.Fatalf("orientation 8 (0,2) = %+v, want R=1 G=1", p)
	}
}

func TestDocumentLayoutDecodeAcceptsAbove16MPWithin64MPCap(t *testing.T) {
	// 4200x4000 = 16.8 MP > visionRaster's 16 MP cap, well under document 64 MP cap.
	// A solid PNG compresses tightly and decodes rapidly.
	pngBytes := encodeSolidPNGForDocumentTest(t, 4200, 4000, color.NRGBA{R: 240, G: 240, B: 240, A: 255})
	page, err := decodeDocumentPageNRGBA(context.Background(), pngBytes)
	if err != nil {
		t.Fatalf("decodeDocumentPageNRGBA rejected 16.8 MP page: %v", err)
	}
	if page.Bounds().Dx() != 4200 || page.Bounds().Dy() != 4000 {
		t.Fatalf("decoded bounds = %v, want 4200x4000", page.Bounds())
	}
}

func TestDocumentLayoutPreprocess1024CapLetterboxAndBGR(t *testing.T) {
	t.Run("caps side at 1024 for tall high-resolution pages", func(t *testing.T) {
		tall := image.NewNRGBA(image.Rect(0, 0, 2400, 3200))
		tensor, lb, err := preprocessDocumentLayoutPage(tall)
		if err != nil {
			t.Fatal(err)
		}
		if lb.scaledW != 768 || lb.scaledH != 1024 || lb.canvasW != 768 || lb.canvasH != 1024 || lb.left != 0 || lb.top != 0 {
			t.Fatalf("unexpected 1024-capped letterbox: %+v", lb)
		}
		if tensor.Name != "images" || tensor.DType != ortworker.DTypeFloat32 || !slices.Equal(tensor.Shape, []int64{1, 3, 1024, 768}) {
			t.Fatalf("unexpected tensor metadata: name=%q dtype=%q shape=%v", tensor.Name, tensor.DType, tensor.Shape)
		}
	})

	t.Run("letterboxes stride-32 with 114/255 padding and BGR planes", func(t *testing.T) {
		// 100x64 -> side=64, scale=0.64, scaledW=64, scaledH=round(40.96)=41,
		// padX=0, padY=23, left=0, top=11, canvasW=64, canvasH=64.
		page := image.NewNRGBA(image.Rect(0, 0, 100, 64))
		fill := color.NRGBA{R: 200, G: 100, B: 50, A: 255}
		for y := 0; y < 64; y++ {
			for x := 0; x < 100; x++ {
				page.SetNRGBA(x, y, fill)
			}
		}
		tensor, lb, err := preprocessDocumentLayoutPage(page)
		if err != nil {
			t.Fatal(err)
		}
		if lb.scaledW != 64 || lb.scaledH != 41 || lb.left != 0 || lb.top != 11 || lb.canvasW != 64 || lb.canvasH != 64 {
			t.Fatalf("unexpected letterbox geometry: %+v", lb)
		}
		if !slices.Equal(tensor.Shape, []int64{1, 3, 64, 64}) {
			t.Fatalf("shape = %v, want [1 3 64 64]", tensor.Shape)
		}
		values, err := tensor.Float32Data()
		if err != nil {
			t.Fatal(err)
		}
		plane := 64 * 64
		// Check top padding pixel (x=5, y=0) and bottom padding pixel (x=5, y=63).
		for _, py := range []int{0, 10, 52, 63} {
			idx := py*64 + 5
			for c := 0; c < 3; c++ {
				if got := values[c*plane+idx]; math.Abs(float64(got)-114.0/255.0) > 1e-6 {
					t.Fatalf("pad pixel (5,%d) plane %d = %v, want %v", py, c, got, float32(114.0/255.0))
				}
			}
		}
		// Check content pixel (x=10, y=top+5=16) is BGR normalized to [0,1].
		idx := (lb.top+5)*64 + 10
		wantPlanes := [3]float64{50.0 / 255.0, 100.0 / 255.0, 200.0 / 255.0} // B, G, R
		for c, want := range wantPlanes {
			if got := values[c*plane+idx]; math.Abs(float64(got)-want) > 1e-6 {
				t.Fatalf("content pixel plane %d = %v, want %v", c, got, want)
			}
		}
	})

	t.Run("enforces minimum side 32 for tiny pages", func(t *testing.T) {
		tiny := image.NewNRGBA(image.Rect(0, 0, 10, 12))
		_, lb, err := preprocessDocumentLayoutPage(tiny)
		if err != nil {
			t.Fatal(err)
		}
		if lb.scaledW != 27 || lb.scaledH != 32 || lb.canvasW != 32 || lb.canvasH != 32 || lb.left != 2 || lb.top != 0 {
			t.Fatalf("unexpected tiny page letterbox: %+v", lb)
		}
	})
}

func TestDocumentLayoutTransparentBackgroundPreservesWhiteAfterResize(t *testing.T) {
	// 200x140 triggers bilinear downscale (side=128, scale=0.64 -> 128x90, top=3, canvas=128x96).
	src := image.NewNRGBA(image.Rect(0, 0, 200, 140))
	transparentWhite := color.NRGBA{R: 255, G: 255, B: 255, A: 0}
	opaqueBlack := color.NRGBA{R: 0, G: 0, B: 0, A: 255}
	for y := 0; y < 140; y++ {
		for x := 0; x < 200; x++ {
			if x >= 40 && x < 160 && y >= 50 && y < 90 {
				src.SetNRGBA(x, y, opaqueBlack)
			} else {
				src.SetNRGBA(x, y, transparentWhite)
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, src); err != nil {
		t.Fatal(err)
	}

	page, err := decodeDocumentPageNRGBA(context.Background(), buf.Bytes())
	if err != nil {
		t.Fatalf("decodeDocumentPageNRGBA: %v", err)
	}
	if p := page.NRGBAAt(10, 10); p != (color.NRGBA{R: 255, G: 255, B: 255, A: 255}) {
		t.Fatalf("decoded transparent white background pixel = %+v, want opaque white", p)
	}
	if p := page.NRGBAAt(100, 70); p != opaqueBlack {
		t.Fatalf("decoded opaque black text pixel = %+v, want opaque black", p)
	}

	tensor, lb, err := preprocessDocumentLayoutPage(page)
	if err != nil {
		t.Fatalf("preprocessDocumentLayoutPage: %v", err)
	}
	if lb.scaledW >= 200 || lb.scaledH >= 140 {
		t.Fatalf("expected downscale in letterbox, got %+v", lb)
	}
	values, err := tensor.Float32Data()
	if err != nil {
		t.Fatalf("Float32Data: %v", err)
	}
	plane := lb.canvasW * lb.canvasH

	bgSamples := [][2]int{
		{lb.left + 8, lb.top + 8},
		{lb.left + lb.scaledW - 8, lb.top + lb.scaledH - 8},
	}
	for _, pt := range bgSamples {
		idx := pt[1]*lb.canvasW + pt[0]
		for c := 0; c < 3; c++ {
			got := values[c*plane+idx]
			if math.Abs(float64(got)-1.0) > 1e-4 {
				t.Fatalf("resized background pixel (%d,%d) plane %d = %v, want ~1.0 (not premultiplied black)", pt[0], pt[1], c, got)
			}
		}
	}

	textX := lb.left + lb.scaledW/2
	textY := lb.top + lb.scaledH/2
	textIdx := textY*lb.canvasW + textX
	for c := 0; c < 3; c++ {
		got := values[c*plane+textIdx]
		if got >= 0.2 {
			t.Fatalf("resized dark text pixel (%d,%d) plane %d = %v, want < 0.2", textX, textY, c, got)
		}
	}
}

func TestDocumentLayoutPostprocessRestorationSkipAndFailClosed(t *testing.T) {
	lb := documentLayoutLetterbox{
		width:   800,
		height:  600,
		scaledW: 200,
		scaledH: 150,
		left:    16,
		top:     10,
		canvasW: 224,
		canvasH: 160,
	}
	raw := []float32{
		// Low confidence <= 0.25 -> skipped
		16, 10, 116, 85, 0.25, 0,
		16, 10, 116, 85, 0.10, 1,
		// Degenerate edge boxes (clamped to zero area) -> skipped without failing page
		-50, 10, 5, 80, 0.95, 1, // x1,x2 both < left -> clamp to 0
		230, 10, 250, 80, 0.92, 2, // x1,x2 both > left+scaledW -> clamp to 1
		100, 10, 100, 80, 0.91, 3, // zero width
		// Valid boxes with ties + clamping
		16, 10, 116, 85, 0.60, 1, // TEXT: [0, 0, 0.5, 0.5]
		6, 5, 226, 170, 0.90, 0, // TITLE: clamps to [0, 0, 1, 1]
		66, 40, 166, 130, 0.90, 5, // TABLE: [0.25, 0.2, 0.75, 0.8] (same score as TITLE -> stable order keeps TITLE first)
		116, 85, 216, 160, 0.80, 9, // FORMULA_CAPTION: [0.5, 0.5, 1, 1]
	}
	tensor, err := ortworker.Float32Tensor("output0", []int64{1, int64(len(raw) / 6), 6}, raw)
	if err != nil {
		t.Fatal(err)
	}
	res, err := postprocessDocumentLayoutOutput(tensor, lb, "art-1")
	if err != nil {
		t.Fatalf("postprocessDocumentLayoutOutput: %v", err)
	}
	if res.ImageArtifactId != "art-1" || res.Width != 800 || res.Height != 600 || len(res.Regions) != 4 {
		t.Fatalf("unexpected result header/count: %+v", res)
	}
	wantRoles := []runtimev1.DocumentRegionRole{
		runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TITLE,
		runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TABLE,
		runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_FORMULA_CAPTION,
		runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TEXT,
	}
	for i, want := range wantRoles {
		if res.Regions[i].GetRole() != want {
			t.Fatalf("region[%d].Role = %v, want %v", i, res.Regions[i].GetRole(), want)
		}
	}
	// Verify restored box for TABLE: (66-16)/200=0.25, (40-10)/150=0.2, (166-16)/200=0.75, (130-10)/150=0.8.
	tb := res.Regions[1].GetBox()
	if math.Abs(tb.X1-0.25) > 1e-6 || math.Abs(tb.Y1-0.2) > 1e-6 || math.Abs(tb.X2-0.75) > 1e-6 || math.Abs(tb.Y2-0.8) > 1e-6 {
		t.Fatalf("restored TABLE box = %+v, want [0.25,0.2,0.75,0.8]", tb)
	}
	// Verify all 10 class IDs 0..9 map to DocumentRegionRole 1..10.
	allClasses := make([]float32, 0, 10*6)
	for cls := 0; cls < 10; cls++ {
		allClasses = append(allClasses, 16, 10, 116, 85, float32(0.99-0.01*float64(cls)), float32(cls))
	}
	allTensor, err := ortworker.Float32Tensor("output0", []int64{1, 10, 6}, allClasses)
	if err != nil {
		t.Fatal(err)
	}
	allRes, err := postprocessDocumentLayoutOutput(allTensor, lb, "art-all")
	if err != nil || len(allRes.Regions) != 10 {
		t.Fatalf("all-class mapping failed: res=%+v err=%v", allRes, err)
	}
	for cls := 0; cls < 10; cls++ {
		wantRole := runtimev1.DocumentRegionRole(cls + 1)
		if allRes.Regions[cls].GetRole() != wantRole {
			t.Fatalf("cls %d mapped to %v, want %v", cls, allRes.Regions[cls].GetRole(), wantRole)
		}
	}

	// Fail closed cases.
	nan32 := float32(math.NaN())
	inf32 := float32(math.Inf(1))
	badRows := []struct {
		name string
		row  []float32
	}{
		{"NaN score", []float32{16, 10, 116, 85, nan32, 0}},
		{"Inf score", []float32{16, 10, 116, 85, inf32, 0}},
		{"score > 1", []float32{16, 10, 116, 85, 1.01, 0}},
		{"score < 0", []float32{16, 10, 116, 85, -0.01, 0}},
		{"non-integer class", []float32{16, 10, 116, 85, 0.8, 1.5}},
		{"negative class", []float32{16, 10, 116, 85, 0.8, -1}},
		{"out-of-range class", []float32{16, 10, 116, 85, 0.8, 10}},
		{"NaN coord", []float32{nan32, 10, 116, 85, 0.8, 0}},
		{"Inf coord", []float32{16, 10, 116, inf32, 0.8, 0}},
	}
	for _, tc := range badRows {
		badTensor, err := ortworker.Float32Tensor("output0", []int64{1, 1, 6}, tc.row)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := postprocessDocumentLayoutOutput(badTensor, lb, "art-bad"); err == nil {
			t.Fatalf("case %q: expected fail-closed error, got nil", tc.name)
		}
	}
}

// TestDocumentLayoutORTHelperProcess acts as a fake supervised ort-worker subprocess
// speaking the exact private binary-framed wire protocol for DocumentPageHost tests.
func TestDocumentLayoutORTHelperProcess(t *testing.T) {
	if os.Getenv("NIMI_ENGINE_DOC_LAYOUT_ORT_HELPER") != "1" {
		return
	}
	tracePath := os.Getenv("NIMI_ENGINE_DOC_LAYOUT_TRACE_PATH")
	appendTrace := func(line string) {
		if tracePath == "" {
			return
		}
		f, err := os.OpenFile(tracePath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			return
		}
		_, _ = fmt.Fprintln(f, line)
		_ = f.Close()
	}
	appendTrace("spawn")

	type helperTensorMeta struct {
		Name       string                `json:"name"`
		DType      ortworker.TensorDType `json:"dtype"`
		Shape      []int64               `json:"shape"`
		ByteLength int64                 `json:"byte_length"`
	}
	type helperReq struct {
		Op          string                 `json:"op"`
		Load        *ortworker.LoadRequest `json:"load,omitempty"`
		Inputs      []helperTensorMeta     `json:"inputs,omitempty"`
		OutputNames []string               `json:"output_names,omitempty"`
	}
	type helperResp struct {
		OK      bool                   `json:"ok"`
		Error   *ortworker.WorkerError `json:"error,omitempty"`
		Probe   *ortworker.ProbeResult `json:"probe,omitempty"`
		Load    *ortworker.LoadResult  `json:"load,omitempty"`
		Outputs []helperTensorMeta     `json:"outputs,omitempty"`
	}

	writeFrame := func(w *bufio.Writer, resp helperResp, payload []byte) error {
		hdr, err := json.Marshal(resp)
		if err != nil {
			return err
		}
		var lenBuf [4]byte
		binary.LittleEndian.PutUint32(lenBuf[:], uint32(len(hdr)))
		if _, err := w.Write(lenBuf[:]); err != nil {
			return err
		}
		if _, err := w.Write(hdr); err != nil {
			return err
		}
		if len(payload) > 0 {
			if _, err := w.Write(payload); err != nil {
				return err
			}
		}
		return w.Flush()
	}

	reader := bufio.NewReaderSize(os.Stdin, 64<<10)
	writer := bufio.NewWriterSize(os.Stdout, 64<<10)
	loadedModel := ""

	for {
		var lenBuf [4]byte
		if _, err := io.ReadFull(reader, lenBuf[:]); err != nil {
			os.Exit(0)
		}
		hdrLen := binary.LittleEndian.Uint32(lenBuf[:])
		hdrBytes := make([]byte, hdrLen)
		if _, err := io.ReadFull(reader, hdrBytes); err != nil {
			os.Exit(1)
		}
		var req helperReq
		if err := json.Unmarshal(hdrBytes, &req); err != nil {
			os.Exit(1)
		}
		var inputBytes int64
		for _, in := range req.Inputs {
			inputBytes += in.ByteLength
		}
		if inputBytes > 0 {
			if _, err := io.CopyN(io.Discard, reader, inputBytes); err != nil {
				os.Exit(1)
			}
		}
		switch req.Op {
		case "probe":
			_ = writeFrame(writer, helperResp{
				OK: true,
				Probe: &ortworker.ProbeResult{
					ORTVersion: ortworker.ExpectedORTVersion,
					APIVersion: ortworker.ORTAPIVersion,
					Providers:  []string{"CPUExecutionProvider"},
				},
			}, nil)
		case "load":
			reused := loadedModel != "" && req.Load != nil && loadedModel == req.Load.ModelPath
			if req.Load != nil {
				loadedModel = req.Load.ModelPath
			}
			appendTrace(fmt.Sprintf("load reused=%t", reused))
			_ = writeFrame(writer, helperResp{
				OK: true,
				Load: &ortworker.LoadResult{
					Reused: reused,
					Inputs: []ortworker.TensorSpec{{
						Name:  "images",
						DType: ortworker.DTypeFloat32,
						Shape: []int64{1, 3, -1, -1},
					}},
					Outputs: []ortworker.TensorSpec{{
						Name:  "output0",
						DType: ortworker.DTypeFloat32,
						Shape: []int64{1, -1, 6},
					}},
				},
			}, nil)
		case "run":
			appendTrace("run")
			// Emit 2 valid regions (TITLE and TEXT) within a 64x64 canvas.
			dets := []float32{
				4, 4, 60, 20, 0.92, 0, // TITLE
				4, 24, 60, 60, 0.78, 1, // TEXT
			}
			outTensor, err := ortworker.Float32Tensor("output0", []int64{1, 2, 6}, dets)
			if err != nil {
				os.Exit(1)
			}
			_ = writeFrame(writer, helperResp{
				OK: true,
				Outputs: []helperTensorMeta{{
					Name:       "output0",
					DType:      ortworker.DTypeFloat32,
					Shape:      []int64{1, 2, 6},
					ByteLength: int64(len(outTensor.Data)),
				}},
			}, outTensor.Data)
		case "shutdown":
			appendTrace("shutdown")
			_ = writeFrame(writer, helperResp{OK: true}, nil)
			os.Exit(0)
		default:
			os.Exit(1)
		}
	}
}

func TestDocumentPageHostResidentORTReuseRetireStopAndSelfHeal(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("ONNX Runtime native package unsupported on %s: %v", platform, err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatal(err)
	}
	hashes := attachCountingProofHasher(mgr)

	ortRoot := t.TempDir()
	libPath := filepath.Join(ortRoot, identity.LibraryName)
	if err := os.WriteFile(libPath, []byte("ort-lib"), 0o600); err != nil {
		t.Fatal(err)
	}
	if installed := ortworker.BundledORTLibraryPath(); installed != "" {
		ortRoot = filepath.Dir(installed)
		libPath = installed
	}

	modelDir := t.TempDir()
	binding, _ := writeVerifiedModelFixture(t, modelDir, "doclayout.onnx", []byte("doclayout-onnx-bytes"), "asset-doclayout-1", capabilitydriver.DocumentSlot)
	tracePath := filepath.Join(t.TempDir(), "ort-trace.log")

	host := NewDocumentPageHost(mgr)
	host.ortExecutablePath = exe
	host.ortExtraArgs = []string{"-test.run=^TestDocumentLayoutORTHelperProcess$", "--"}
	host.ortExtraEnv = []string{
		"NIMI_ENGINE_DOC_LAYOUT_ORT_HELPER=1",
		"NIMI_ENGINE_DOC_LAYOUT_TRACE_PATH=" + tracePath,
	}
	defer func() { _ = host.Stop() }()

	page1 := encodeSolidPNGForDocumentTest(t, 64, 64, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
	page2 := encodeSolidPNGForDocumentTest(t, 64, 64, color.NRGBA{R: 200, G: 200, B: 200, A: 255})
	makePlan := func(artifactID string, img []byte) *capabilitydriver.DocumentPlan {
		return &capabilitydriver.DocumentPlan{
			Contract:   "document.layout",
			ArtifactID: artifactID,
			Image:      img,
			Width:      64,
			Height:     64,
			Binding:    binding,
			ORT: &capabilitydriver.ONNXRuntimeInvocationPlan{
				PackageVersion:         ONNXRuntimePackageVersion,
				APIVersion:             ONNXRuntimeAPIVersion,
				ConsumerID:             ONNXRuntimeDocumentConsumerID,
				SelectedSourceRecordID: "ort-doc-rec",
				PackageRoot:            ortRoot,
				LibraryPath:            libPath,
				ArchiveSHA256:          identity.ArchiveSHA256,
				LibrarySHA256:          identity.ExpectedFileSHA256[identity.LibraryName],
				ModelPath:              binding.AbsolutePath,
			},
		}
	}

	// Execute 2 pages sequentially: must spawn 1 worker, reuse session (reused=true on page 2), hash proof 1 time.
	layout1, ocr1, err := host.ExecuteDocumentPage(context.Background(), makePlan("page-1", page1), func() error { return nil })
	if err != nil || ocr1 != nil || layout1 == nil || len(layout1.Regions) != 2 {
		t.Fatalf("page 1 layout failed: layout=%+v ocr=%+v err=%v", layout1, ocr1, err)
	}
	if layout1.Regions[0].GetRole() != runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TITLE ||
		layout1.Regions[1].GetRole() != runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TEXT {
		t.Fatalf("unexpected page 1 roles: %+v", layout1.Regions)
	}
	layout2, ocr2, err := host.ExecuteDocumentPage(context.Background(), makePlan("page-2", page2), func() error { return nil })
	if err != nil || ocr2 != nil || layout2 == nil || len(layout2.Regions) != 2 {
		t.Fatalf("page 2 layout failed: layout=%+v ocr=%+v err=%v", layout2, ocr2, err)
	}
	if got := hashes.Load(); got != 1 {
		t.Fatalf("2 consecutive layout pages hashed model %d times, want 1", got)
	}
	if !host.residentModelAssets.uses(binding.ModelAssetID) {
		t.Fatal("expected DocumentPageHost to hold resident model asset after layout inference")
	}

	traceRaw, err := os.ReadFile(tracePath)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(traceRaw)), "\n")
	wantLines := []string{"spawn", "load reused=false", "run", "load reused=true", "run"}
	if !slices.Equal(lines, wantLines) {
		t.Fatalf("resident ORT trace = %v, want %v", lines, wantLines)
	}

	// RetireModelAsset stops the resident worker, clears residency, and invalidates proof cache.
	retired, err := host.RetireModelAsset(binding.ModelAssetID)
	if !retired || err != nil {
		t.Fatalf("RetireModelAsset: retired=%v err=%v", retired, err)
	}
	if host.residentModelAssets.uses(binding.ModelAssetID) || host.ortClient != nil {
		t.Fatal("RetireModelAsset did not release resident ORT worker and model asset")
	}

	// Next page re-hashes once and spawns a fresh worker.
	if _, _, err := host.ExecuteDocumentPage(context.Background(), makePlan("page-3", page1), nil); err != nil {
		t.Fatalf("page 3 after retirement failed: %v", err)
	}
	if got := hashes.Load(); got != 2 {
		t.Fatalf("post-retirement page hashed model %d times, want 2", got)
	}

	// Stop closes the resident worker cleanly and is idempotent.
	if err := host.Stop(); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if host.ortClient != nil || host.residentModelAssets.uses(binding.ModelAssetID) {
		t.Fatal("Stop did not clear resident worker and model assets")
	}
	if err := host.Stop(); err != nil {
		t.Fatalf("second Stop: %v", err)
	}

	// retiringORT self-healing test: fail waitTree on first 2 attempts, then confirm exit and verify host recovers!
	var waitTreeCalls atomic.Int32
	host.ortWaitTree = func(ctx context.Context, lifecycle *supervisorProcessLifecycle) error {
		if waitTreeCalls.Add(1) <= 2 {
			return errors.New("descendant worker process still alive")
		}
		return waitORTProcessTreeExitBounded(ctx, lifecycle)
	}
	// Spawn a healthy worker first.
	if _, _, err := host.ExecuteDocumentPage(context.Background(), makePlan("page-4", page1), nil); err != nil {
		t.Fatalf("page 4 setup failed: %v", err)
	}
	// Force retirement while waitTree fails (call #1) -> worker enters retiringORT.
	if retired, err := host.RetireModelAsset(binding.ModelAssetID); retired || err == nil {
		t.Fatalf("expected RetireModelAsset to report unconfirmed exit on call #1: retired=%v err=%v", retired, err)
	}
	// Next execution sees unconfirmed retiringORT (call #2) -> fails closed without respawning.
	_, _, err = host.ExecuteDocumentPage(context.Background(), makePlan("page-5", page1), nil)
	if localexecution.FailureKindOf(err) != localexecution.FailureProcessCrash {
		t.Fatalf("expected FailureProcessCrash while retiringORT unconfirmed, got %v", err)
	}
	// Third check confirms tree exit (call #3) -> host self-heals, spawns fresh worker, and succeeds!
	layout6, _, err := host.ExecuteDocumentPage(context.Background(), makePlan("page-6", page2), nil)
	if err != nil || layout6 == nil || len(layout6.Regions) != 2 {
		t.Fatalf("expected DocumentPageHost to self-heal after retiringORT exits, got layout=%+v err=%v", layout6, err)
	}
	if err := host.Stop(); err != nil {
		t.Fatalf("final Stop: %v", err)
	}
}

func TestDocumentOCRBoundedStderrDiagnostics(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell-script fake python helper is unix-only")
	}
	target := runtime.GOOS + "/" + runtime.GOARCH
	if target != "darwin/arm64" {
		t.Skipf("document OCR profile test requires darwin/arm64 on unix, got %s", target)
	}
	id, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, target, "cpu")
	if err != nil {
		t.Fatal(err)
	}
	modelDir := t.TempDir()
	binding, _ := writeVerifiedModelFixture(t, modelDir, "eng.traineddata", []byte("trained-data-stub"), "asset-ocr-1", capabilitydriver.DocumentSlot)

	makeOCRProfile := func(t *testing.T, script string) string {
		t.Helper()
		root := filepath.Join(t.TempDir(), id.ProfileDigest)
		writePythonDependencyProfileStaticFilesForTest(t, root, DocumentConsumerID, id)
		if err := writePythonDependencyProfileManifest(root, DocumentConsumerID, id); err != nil {
			t.Fatal(err)
		}
		pyPath := managedPythonPath(root)
		if err := os.MkdirAll(filepath.Dir(pyPath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(pyPath, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		return root
	}

	t.Run("non-zero exit surfaces trimmed bounded stderr", func(t *testing.T) {
		root := makeOCRProfile(t, `#!/bin/sh
printf '   tesseract init error: missing tessdata\n' >&2
# Emit > 40 KiB of extra noise to verify 32 KiB cap.
awk 'BEGIN { for (i=0; i<45000; i++) printf "x" }' >&2
exit 2
`)
		plan := &capabilitydriver.DocumentPlan{
			Contract:      "document.ocr",
			ArtifactID:    "ocr-1",
			Languages:     []string{"eng"},
			Image:         []byte("img"),
			Width:         64,
			Height:        64,
			Binding:       binding,
			ProfileRoot:   root,
			ProfileDigest: id.ProfileDigest,
			DriverDigest:  id.DriverBundleDigest,
		}
		host := &DocumentPageHost{}
		_, _, err := host.ExecuteDocumentPage(context.Background(), plan, nil)
		if err == nil {
			t.Fatal("expected OCR non-zero exit error")
		}
		msg := err.Error()
		if !strings.Contains(msg, "tesseract init error: missing tessdata") {
			t.Fatalf("expected stderr diagnostic in error, got: %q", msg)
		}
		if len(msg) > maxDocumentWorkerStderrBytes+256 {
			t.Fatalf("stderr diagnostic was not bounded to 32 KiB: len=%d", len(msg))
		}
	})

	t.Run("stdout exceeding bound surfaces trimmed stderr", func(t *testing.T) {
		root := makeOCRProfile(t, `#!/bin/sh
printf 'ocr worker overflow hint\n' >&2
dd if=/dev/zero bs=65536 count=70 2>/dev/null
`)
		plan := &capabilitydriver.DocumentPlan{
			Contract:      "document.ocr",
			ArtifactID:    "ocr-2",
			Languages:     []string{"eng"},
			Image:         []byte("img"),
			Width:         64,
			Height:        64,
			Binding:       binding,
			ProfileRoot:   root,
			ProfileDigest: id.ProfileDigest,
			DriverDigest:  id.DriverBundleDigest,
		}
		host := &DocumentPageHost{}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _, err := host.ExecuteDocumentPage(ctx, plan, nil)
		if err == nil {
			t.Fatal("expected OCR output-bound error")
		}
		if !strings.Contains(err.Error(), "exceeds its bound") || !strings.Contains(err.Error(), "ocr worker overflow hint") {
			t.Fatalf("expected bound error with stderr diagnostic, got: %q", err.Error())
		}
	})
}

func encodeSolidPNGForDocumentTest(t *testing.T, w, h int, c color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i] = c.R
		img.Pix[i+1] = c.G
		img.Pix[i+2] = c.B
		img.Pix[i+3] = c.A
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
