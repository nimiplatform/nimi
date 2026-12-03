// @nimi-authority: rule.nimi.runtime.ai-provider.material-normal-map-job
package engine

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"slices"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/mediaimage"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

// Read unassociated pixel channels in the oriented coordinate system shared
// by the material and landmark tasks. In particular, preserve texel alpha.
func visionRaster(ctx context.Context, source []byte) (*image.NRGBA, error) {
	info, raster, err := mediaimage.Decode(source, 32<<20, 16<<20)
	if err != nil {
		return nil, err
	}
	width, height := raster.Bounds().Dx(), raster.Bounds().Dy()
	out := image.NewNRGBA(image.Rect(0, 0, int(info.Width), int(info.Height)))
	for y := 0; y < out.Bounds().Dy(); y++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		for x := 0; x < out.Bounds().Dx(); x++ {
			sx, sy := x, y
			switch info.Orientation {
			case 2:
				sx = width - 1 - x
			case 3:
				sx, sy = width-1-x, height-1-y
			case 4:
				sy = height - 1 - y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, height-1-x
			case 7:
				sx, sy = width-1-y, height-1-x
			case 8:
				sx, sy = width-1-y, x
			}
			pixel := color.NRGBAModel.Convert(raster.At(sx, sy)).(color.NRGBA)
			out.SetNRGBA(x, y, pixel)
		}
	}
	return out, nil
}

// DeepBump's graph consumes one 256-square grayscale tile. Accumulate only
// the unfinished band of each overlapping row, even for large source images.
func inferMaterialNormals(ctx context.Context, client *ortworker.Client, modelPath string, source *image.NRGBA, spec *runtimev1.NormalMapScenarioSpec) ([]byte, error) {
	if spec == nil || (spec.Convention != runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_OPENGL && spec.Convention != runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_DIRECTX) {
		return nil, fmt.Errorf("normal map convention is required")
	}
	strength := 1.0
	if spec.Strength != nil {
		strength = float64(*spec.Strength)
	}
	if math.IsNaN(strength) || strength < 0.1 || strength > 2 {
		return nil, fmt.Errorf("normal strength outside [0.1,2]")
	}
	loaded, err := client.Load(ctx, ortworker.LoadRequest{ModelPath: modelPath})
	if err != nil {
		return nil, fmt.Errorf("load material normal model: %w", err)
	}
	const side, stride = 256, 192
	const area = side * side
	if len(loaded.Inputs) != 1 || len(loaded.Outputs) != 1 || loaded.Inputs[0].Name != "input" || loaded.Inputs[0].DType != ortworker.DTypeFloat32 || loaded.Outputs[0].DType != ortworker.DTypeFloat32 {
		return nil, fmt.Errorf("unexpected material normal model interface")
	}
	outputName := loaded.Outputs[0].Name
	width, height := source.Bounds().Dx(), source.Bounds().Dy()
	out := image.NewNRGBA(source.Bounds())
	band := make([]float32, min(height, side)*width*3)
	gray := make([]float32, area)
	var weight [side]float32
	for n := range weight {
		weight[n] = min(1, (float32(n)+0.5)/64, (side-float32(n)-0.5)/64)
	}
	flushed := 0
	for row := 0; row < height; row += stride {
		top := row - 32
		for column := 0; column < width; column += stride {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			left := column - 32
			for y := range side {
				sy := ((top+y)%height + height) % height
				for x := range side {
					sx := ((left+x)%width + width) % width
					p := source.PixOffset(sx, sy)
					gray[y*side+x] = (float32(source.Pix[p]) + float32(source.Pix[p+1]) + float32(source.Pix[p+2])) / 765
				}
			}
			input, err := ortworker.Float32Tensor("input", []int64{1, 1, side, side}, gray)
			if err != nil {
				return nil, err
			}
			result, err := client.Run(ctx, ortworker.RunRequest{Inputs: []ortworker.TensorValue{input}, OutputNames: []string{outputName}})
			if err != nil {
				return nil, fmt.Errorf("infer material normal tile: %w", err)
			}
			if len(result.Outputs) != 1 || result.Outputs[0].Name != outputName || !slices.Equal(result.Outputs[0].Shape, []int64{1, 3, side, side}) {
				return nil, fmt.Errorf("unexpected normal tile geometry")
			}
			values, err := result.Outputs[0].Float32Data()
			if err != nil || len(values) != 3*area {
				return nil, fmt.Errorf("invalid normal tile data")
			}
			for y := max(0, -top); y < min(side, height-top); y++ {
				for x := max(0, -left); x < min(side, width-left); x++ {
					idx := y*side + x
					dst := 3 * (((top+y)%side)*width + left + x)
					for c := range 3 {
						band[dst+c] += (values[idx+c*area] - 0.5) * weight[x] * weight[y]
					}
				}
			}
		}
		end := top + stride
		if row+stride >= height {
			end = height
		}
		for ; flushed < end; flushed++ {
			offset := (flushed % side) * width * 3
			for x := range width {
				p := offset + 3*x
				nx, ny, nz := float64(band[p])*strength, float64(band[p+1])*strength, float64(band[p+2])
				if spec.Convention == runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_DIRECTX {
					ny = -ny
				}
				magnitude := math.Sqrt(nx*nx + ny*ny + nz*nz)
				if math.IsNaN(magnitude) || math.IsInf(magnitude, 0) {
					return nil, fmt.Errorf("nonfinite material normal")
				}
				if magnitude == 0 {
					nx, ny, nz, magnitude = 0, 0, 1, 1
				}
				encode := func(value float64) uint8 {
					return uint8(math.RoundToEven((max(-1, min(1, value/magnitude)) + 1) * 127.5))
				}
				out.SetNRGBA(x, flushed, color.NRGBA{R: encode(nx), G: encode(ny), B: encode(nz), A: source.NRGBAAt(x, flushed).A})
			}
			clear(band[offset : offset+3*width])
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, out); err != nil {
		return nil, err
	}
	return encoded.Bytes(), ctx.Err()
}
