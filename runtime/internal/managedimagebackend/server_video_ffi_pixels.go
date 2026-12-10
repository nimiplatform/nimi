//go:build windows || (darwin && arm64 && cgo)

package managedimagebackend

import (
	"bytes"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
)

const (
	maxFFIVideoFrames  = 512
	maxFFIAudioSamples = 1 << 30
)

func decodeFFIReferenceImage(encoded []byte) (VideoFrame, error) {
	decoded, _, err := image.Decode(bytes.NewReader(encoded))
	if err != nil {
		return VideoFrame{}, videoError(VideoErrorInference, fmt.Errorf("decode reference image: %w", err))
	}
	bounds := decoded.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	count, overflow := checkedVideoByteCount(width, height, 3)
	if overflow {
		return VideoFrame{}, videoError(VideoErrorInference, fmt.Errorf("reference image shape overflows"))
	}
	pixels := make([]byte, count)
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			r, g, b, _ := decoded.At(bounds.Min.X+x, bounds.Min.Y+y).RGBA()
			offset := (y*width + x) * 3
			pixels[offset] = byte(r >> 8)
			pixels[offset+1] = byte(g >> 8)
			pixels[offset+2] = byte(b >> 8)
		}
	}
	return VideoFrame{Width: width, Height: height, RGBBytes: pixels}, nil
}
