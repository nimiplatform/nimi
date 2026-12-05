// @nimi-authority: rule.nimi.runtime.ai-provider.document-layout
package engine

import (
	"context"
	"fmt"
	"image"
	"image/color"
	"math"
	"sort"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediaimage"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
	xdraw "golang.org/x/image/draw"
	"google.golang.org/protobuf/proto"
)

const (
	documentLayoutMaxSide  = 1024
	documentLayoutStride   = 32
	documentLayoutPadValue = float32(114.0 / 255.0)
	documentLayoutMinScore = 0.25
)

// DocStructBench class indices 0..9 map directly to DocumentRegionRole 1..10.
var documentLayoutRoles = [10]runtimev1.DocumentRegionRole{
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TITLE,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TEXT,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_ABANDON,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_FIGURE,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_FIGURE_CAPTION,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TABLE,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TABLE_CAPTION,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TABLE_FOOTNOTE,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_ISOLATED_FORMULA,
	runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_FORMULA_CAPTION,
}

type documentLayoutLetterbox struct {
	width   int
	height  int
	scaledW int
	scaledH int
	left    int
	top     int
	canvasW int
	canvasH int
}

// decodeDocumentPageNRGBA decodes a static page within the document page limits
// (32 MiB / 64 MP) and applies its EXIF orientation into an opaque 0-origin NRGBA raster.
func decodeDocumentPageNRGBA(ctx context.Context, source []byte) (*image.NRGBA, error) {
	info, raster, err := mediaimage.Decode(source, localexecution.MaxVisionLocateImageBytes, localexecution.MaxVisionLocateImagePixels)
	if err != nil {
		return nil, err
	}
	out, err := transposeDocumentPageNRGBA(ctx, raster, info.Orientation)
	if err != nil {
		return nil, err
	}
	if uint32(out.Bounds().Dx()) != info.Width || uint32(out.Bounds().Dy()) != info.Height {
		return nil, fmt.Errorf("decoded document page dimensions %dx%d differ from oriented header %dx%d", out.Bounds().Dx(), out.Bounds().Dy(), info.Width, info.Height)
	}
	return out, nil
}

func transposeDocumentPageNRGBA(ctx context.Context, raster image.Image, orientation uint16) (*image.NRGBA, error) {
	if raster == nil {
		return nil, fmt.Errorf("decoded document page raster is missing")
	}
	bounds := raster.Bounds()
	srcW, srcH := bounds.Dx(), bounds.Dy()
	if srcW <= 0 || srcH <= 0 {
		return nil, fmt.Errorf("decoded document page is empty")
	}
	outW, outH := srcW, srcH
	if orientation >= 5 && orientation <= 8 {
		outW, outH = srcH, srcW
	}
	minX, minY := bounds.Min.X, bounds.Min.Y
	out := image.NewNRGBA(image.Rect(0, 0, outW, outH))
	for y := 0; y < outH; y++ {
		if ctx != nil {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		for x := 0; x < outW; x++ {
			sx, sy := x, y
			switch orientation {
			case 2:
				sx = srcW - 1 - x
			case 3:
				sx, sy = srcW-1-x, srcH-1-y
			case 4:
				sy = srcH - 1 - y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, srcH-1-x
			case 7:
				sx, sy = srcW-1-y, srcH-1-x
			case 8:
				sx, sy = srcW-1-y, x
			}
			var pixel color.NRGBA
			switch c := raster.At(minX+sx, minY+sy).(type) {
			case color.NRGBA:
				pixel = c
			case color.NRGBA64:
				pixel = color.NRGBA{R: uint8(c.R >> 8), G: uint8(c.G >> 8), B: uint8(c.B >> 8), A: 255}
			default:
				pixel = color.NRGBAModel.Convert(c).(color.NRGBA)
			}
			// Discard alpha before scaling so transparent RGB pages match Pillow convert("RGB")
			// instead of premultiplying transparent white into black during bilinear resize.
			pixel.A = 255
			out.SetNRGBA(x, y, pixel)
		}
	}
	return out, nil
}

// preprocessDocumentLayoutPage applies DocLayout-YOLO stride-32 letterboxing
// capped at 1024 on the longest side and emits a float32 NCHW BGR tensor in [0,1].
func preprocessDocumentLayoutPage(page *image.NRGBA) (ortworker.TensorValue, documentLayoutLetterbox, error) {
	if page == nil {
		return ortworker.TensorValue{}, documentLayoutLetterbox{}, fmt.Errorf("document page raster is required")
	}
	width, height := page.Bounds().Dx(), page.Bounds().Dy()
	if width <= 0 || height <= 0 {
		return ortworker.TensorValue{}, documentLayoutLetterbox{}, fmt.Errorf("document page dimensions must be positive")
	}
	side := max(documentLayoutStride, min(documentLayoutMaxSide, (height/documentLayoutStride)*documentLayoutStride))
	scale := float64(side) / float64(max(width, height))
	scaledW := max(1, int(math.RoundToEven(float64(width)*scale)))
	scaledH := max(1, int(math.RoundToEven(float64(height)*scale)))
	padX := (documentLayoutStride - (scaledW % documentLayoutStride)) % documentLayoutStride
	padY := (documentLayoutStride - (scaledH % documentLayoutStride)) % documentLayoutStride
	left := padX / 2
	top := padY / 2
	canvasW := scaledW + padX
	canvasH := scaledH + padY

	resized := image.NewNRGBA(image.Rect(0, 0, scaledW, scaledH))
	xdraw.BiLinear.Scale(resized, resized.Bounds(), page, page.Bounds(), xdraw.Src, nil)

	planeSize := canvasH * canvasW
	data := make([]float32, 3*planeSize)
	for i := range data {
		data[i] = documentLayoutPadValue
	}
	for y := 0; y < scaledH; y++ {
		dstRow := (top + y) * canvasW
		srcRow := y * resized.Stride
		for x := 0; x < scaledW; x++ {
			p := srcRow + x*4
			idx := dstRow + left + x
			data[idx] = float32(resized.Pix[p+2]) / 255.0           // B -> plane 0
			data[planeSize+idx] = float32(resized.Pix[p+1]) / 255.0 // G -> plane 1
			data[2*planeSize+idx] = float32(resized.Pix[p]) / 255.0 // R -> plane 2
		}
	}

	tensor, err := ortworker.Float32Tensor("images", []int64{1, 3, int64(canvasH), int64(canvasW)}, data)
	if err != nil {
		return ortworker.TensorValue{}, documentLayoutLetterbox{}, err
	}
	return tensor, documentLayoutLetterbox{
		width:   width,
		height:  height,
		scaledW: scaledW,
		scaledH: scaledH,
		left:    left,
		top:     top,
		canvasW: canvasW,
		canvasH: canvasH,
	}, nil
}

func inferDocumentLayout(ctx context.Context, client *ortworker.Client, modelPath string, page *image.NRGBA, artifactID string) (*runtimev1.DocumentLayoutResult, error) {
	loaded, err := client.Load(ctx, ortworker.LoadRequest{ModelPath: modelPath})
	if err != nil {
		return nil, fmt.Errorf("load document layout model: %w", err)
	}
	if len(loaded.Inputs) != 1 || loaded.Inputs[0].Name != "images" || loaded.Inputs[0].DType != ortworker.DTypeFloat32 || len(loaded.Inputs[0].Shape) != 4 {
		return nil, fmt.Errorf("selected layout model has an unsupported input interface")
	}
	if len(loaded.Outputs) != 1 || loaded.Outputs[0].Name == "" || loaded.Outputs[0].DType != ortworker.DTypeFloat32 || len(loaded.Outputs[0].Shape) != 3 {
		return nil, fmt.Errorf("selected layout model has an unsupported output interface")
	}
	input, lb, err := preprocessDocumentLayoutPage(page)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	runRes, err := client.Run(ctx, ortworker.RunRequest{
		Inputs:      []ortworker.TensorValue{input},
		OutputNames: []string{loaded.Outputs[0].Name},
	})
	if err != nil {
		return nil, fmt.Errorf("run document layout inference: %w", err)
	}
	if len(runRes.Outputs) != 1 {
		return nil, fmt.Errorf("selected layout model returned %d outputs, want 1", len(runRes.Outputs))
	}
	return postprocessDocumentLayoutOutput(runRes.Outputs[0], lb, artifactID)
}

func postprocessDocumentLayoutOutput(out ortworker.TensorValue, lb documentLayoutLetterbox, artifactID string) (*runtimev1.DocumentLayoutResult, error) {
	if out.DType != ortworker.DTypeFloat32 || len(out.Shape) != 3 || out.Shape[0] != 1 || out.Shape[1] < 0 || out.Shape[2] != 6 {
		return nil, fmt.Errorf("selected layout model returned an unsupported tensor shape %v", out.Shape)
	}
	values, err := out.Float32Data()
	if err != nil {
		return nil, fmt.Errorf("decode layout output tensor: %w", err)
	}
	count := int(out.Shape[1])
	if len(values) != count*6 {
		return nil, fmt.Errorf("layout output tensor length %d does not match shape %v", len(values), out.Shape)
	}
	regions := make([]*runtimev1.DocumentLayoutRegion, 0, count)
	for i := 0; i < count; i++ {
		base := i * 6
		x1 := float64(values[base+0])
		y1 := float64(values[base+1])
		x2 := float64(values[base+2])
		y2 := float64(values[base+3])
		score := float64(values[base+4])
		cls := float64(values[base+5])

		if isNonFiniteFloat64(score) || score < 0 || score > 1 {
			return nil, fmt.Errorf("invalid document region confidence")
		}
		if score <= documentLayoutMinScore {
			continue
		}
		if isNonFiniteFloat64(cls) || math.Trunc(cls) != cls || cls < 0 || cls >= float64(len(documentLayoutRoles)) {
			return nil, fmt.Errorf("unknown document region class")
		}

		rx1 := (x1 - float64(lb.left)) / float64(lb.scaledW)
		ry1 := (y1 - float64(lb.top)) / float64(lb.scaledH)
		rx2 := (x2 - float64(lb.left)) / float64(lb.scaledW)
		ry2 := (y2 - float64(lb.top)) / float64(lb.scaledH)
		if isNonFiniteFloat64(rx1) || isNonFiniteFloat64(ry1) || isNonFiniteFloat64(rx2) || isNonFiniteFloat64(ry2) {
			return nil, fmt.Errorf("document engine returned a non-finite coordinate")
		}
		nx1 := clampUnitFloat64(rx1)
		ny1 := clampUnitFloat64(ry1)
		nx2 := clampUnitFloat64(rx2)
		ny2 := clampUnitFloat64(ry2)
		if nx1 >= nx2 || ny1 >= ny2 {
			continue
		}
		regions = append(regions, &runtimev1.DocumentLayoutRegion{
			Role:       documentLayoutRoles[int(cls)],
			Box:        &runtimev1.VisionLocateBox{X1: nx1, Y1: ny1, X2: nx2, Y2: ny2},
			Confidence: proto.Float64(score),
		})
	}
	sort.SliceStable(regions, func(i, j int) bool {
		return regions[i].GetConfidence() > regions[j].GetConfidence()
	})
	return &runtimev1.DocumentLayoutResult{
		ImageArtifactId: artifactID,
		Width:           uint32(lb.width),
		Height:          uint32(lb.height),
		Regions:         regions,
	}, nil
}

func isNonFiniteFloat64(v float64) bool {
	return math.IsNaN(v) || math.IsInf(v, 0)
}

func clampUnitFloat64(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}
