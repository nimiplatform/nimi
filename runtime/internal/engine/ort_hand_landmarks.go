// @nimi-authority: rule.nimi.runtime.ai-provider.hand-landmarks-job
package engine

import (
	"context"
	"fmt"
	"image"
	"math"
	"slices"
	"sort"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

type handPoint struct{ x, y float64 }
type handCrop struct{ origin, horizontal, vertical handPoint }
type palmCandidate struct {
	x, y, w, h, score float64
	anchors           [7]handPoint
}

func (crop handCrop) point(x, y float64) handPoint {
	return handPoint{crop.origin.x + x*crop.horizontal.x + y*crop.vertical.x, crop.origin.y + x*crop.horizontal.y + y*crop.vertical.y}
}

func sampleHandInput(src *image.NRGBA, crop handCrop, side int) (ortworker.TensorValue, error) {
	values := make([]float32, side*side*3)
	width, height := src.Bounds().Dx(), src.Bounds().Dy()
	for row := range side {
		for col := range side {
			pt := crop.point(float64(col)+.5, float64(row)+.5)
			x, y := pt.x-.5, pt.y-.5
			if x < -0.5 || y < -0.5 || x >= float64(width)-.5 || y >= float64(height)-.5 {
				continue
			}
			x, y = max(0, x), max(0, y)
			ix, iy := int(x), int(y)
			dx, dy := x-float64(ix), y-float64(iy)
			for ky := range 2 {
				for kx := range 2 {
					weightX, weightY := 1-dx, 1-dy
					if kx == 1 {
						weightX = dx
					}
					if ky == 1 {
						weightY = dy
					}
					idx := src.PixOffset(min(width-1, ix+kx), min(height-1, iy+ky))
					for c := range 3 {
						values[3*(row*side+col)+c] += float32(float64(src.Pix[idx+c]) * weightX * weightY / 255)
					}
				}
			}
		}
	}
	return ortworker.Float32Tensor("input_1", []int64{1, int64(side), int64(side), 3}, values)
}

func runHandTensors(ctx context.Context, client *ortworker.Client, input ortworker.TensorValue, shapes [][]int64) ([][]float32, error) {
	names := []string{"Identity", "Identity_1"}
	result, err := client.Run(ctx, ortworker.RunRequest{Inputs: []ortworker.TensorValue{input}, OutputNames: names})
	if err != nil {
		return nil, fmt.Errorf("run hand inference: %w", err)
	}
	if len(result.Outputs) != len(names) {
		return nil, fmt.Errorf("incomplete hand inference output")
	}
	out := make([][]float32, len(names))
	for i, t := range result.Outputs {
		if t.Name != names[i] || !slices.Equal(t.Shape, shapes[i]) {
			return nil, fmt.Errorf("unexpected hand tensor %q shape %v", t.Name, t.Shape)
		}
		values, err := t.Float32Data()
		if err != nil {
			return nil, err
		}
		for _, v := range values {
			if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
				return nil, fmt.Errorf("nonfinite hand inference output")
			}
		}
		out[i] = values
	}
	return out, nil
}

func detectPalms(ctx context.Context, client *ortworker.Client, src *image.NRGBA) ([]palmCandidate, error) {
	const side = 192
	width, height := float64(src.Bounds().Dx()), float64(src.Bounds().Dy())
	size := max(width, height)
	scale := size / side
	x, y := (width-size)/2, (height-size)/2
	input, err := sampleHandInput(src, handCrop{handPoint{x, y}, handPoint{scale, 0}, handPoint{0, scale}}, side)
	if err != nil {
		return nil, err
	}
	out, err := runHandTensors(ctx, client, input, [][]int64{{1, 2016, 18}, {1, 2016, 1}})
	if err != nil {
		return nil, err
	}
	var candidates []palmCandidate
	i := 0
	for _, grid := range []struct{ size, copies int }{{24, 2}, {12, 6}} {
		for row := range grid.size {
			for col := range grid.size {
				for range grid.copies {
					raw, score := out[0][i*18:i*18+18], float64(out[1][i])
					i++
					if score < 0 {
						continue
					}
					ax, ay := x+(float64(col)+.5)*size/float64(grid.size), y+(float64(row)+.5)*size/float64(grid.size)
					w, h := float64(raw[2])*scale, float64(raw[3])*scale
					if w <= 0 || h <= 0 {
						continue
					}
					p := palmCandidate{x: ax + float64(raw[0])*scale - w/2, y: ay + float64(raw[1])*scale - h/2, w: w, h: h, score: score}
					for j := range p.anchors {
						p.anchors[j] = handPoint{ax + float64(raw[4+2*j])*scale, ay + float64(raw[5+2*j])*scale}
					}
					candidates = append(candidates, p)
				}
			}
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].score > candidates[j].score })
	palms := make([]palmCandidate, 0)
	for _, p := range candidates {
		overlap := slices.ContainsFunc(palms, func(q palmCandidate) bool {
			area := max(0, min(p.x+p.w, q.x+q.w)-max(p.x, q.x)) * max(0, min(p.y+p.h, q.y+q.h)-max(p.y, q.y))
			return area > .3*(p.w*p.h+q.w*q.h-area)
		})
		if !overlap {
			palms = append(palms, p)
		}
	}
	return palms, nil
}

func palmCrop(p palmCandidate) (handCrop, bool) {
	wrist, middle := p.anchors[0], p.anchors[2]
	dx, dy := middle.x-wrist.x, middle.y-wrist.y
	distance := math.Hypot(dx, dy)
	if distance < 1 {
		return handCrop{}, false
	}
	c, s := -dy/distance, dx/distance
	left, right, top, bottom := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
	for _, a := range p.anchors {
		x, y := a.x*c+a.y*s, -a.x*s+a.y*c
		left, right = min(left, x), max(right, x)
		top, bottom = min(top, y), max(bottom, y)
	}
	span := max(right-left, bottom-top) * 3
	scale := span / 224
	x, y := (left+right-span)/2, (top+bottom-span)/2-.4*(bottom-top)
	return handCrop{handPoint{x*c - y*s, x*s + y*c}, handPoint{c * scale, s * scale}, handPoint{-s * scale, c * scale}}, true
}

func inferHandLandmarks(ctx context.Context, client *ortworker.Client, palmModel, handModel string, src *image.NRGBA, artifactID string) (*runtimev1.HandLandmarksResult, error) {
	if _, err := client.Load(ctx, ortworker.LoadRequest{ModelPath: palmModel}); err != nil {
		return nil, fmt.Errorf("load palm detector: %w", err)
	}
	palms, err := detectPalms(ctx, client, src)
	if err != nil {
		return nil, err
	}
	result := &runtimev1.HandLandmarksResult{ImageArtifactId: artifactID, Width: uint32(src.Bounds().Dx()), Height: uint32(src.Bounds().Dy())}
	if len(palms) == 0 {
		return result, ctx.Err()
	}
	if _, err := client.Load(ctx, ortworker.LoadRequest{ModelPath: handModel}); err != nil {
		return nil, fmt.Errorf("load hand landmark model: %w", err)
	}
	for _, p := range palms {
		crop, ok := palmCrop(p)
		if !ok {
			continue
		}
		input, err := sampleHandInput(src, crop, 224)
		if err != nil {
			return nil, err
		}
		outputs, err := runHandTensors(ctx, client, input, [][]int64{{1, 63}, {1, 1}})
		if err != nil {
			return nil, err
		}
		if outputs[1][0] < .8 {
			continue
		}
		hand := &runtimev1.HandObservation{}
		for j := range 21 {
			pt := crop.point(float64(outputs[0][3*j]), float64(outputs[0][3*j+1]))
			hand.Joints = append(hand.Joints, &runtimev1.HandLandmark{X: float32(pt.x), Y: float32(pt.y)})
		}
		result.Hands = append(result.Hands, hand)
	}
	return result, ctx.Err()
}
