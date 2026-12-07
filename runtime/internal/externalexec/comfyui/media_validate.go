package comfyui

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"math"
	"math/bits"
	"strings"

	"golang.org/x/image/webp"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const (
	mediaMagicSniffBytes      = 64
	maxMP4MetaBoxBytes        = 32 * 1024 * 1024
	maxEBMLMetaBytes          = 16 * 1024 * 1024
	maxAnimatedGIFPixels      = 16 << 20 // 16M pixels per frame canvas guard
	maxAnimatedGIFTotalPixels = 64 << 20 // 64M cumulative decoded pixels across all GIF frames (R2-P1-13)
	maxAnimatedGIFFrames      = 1024     // bounded frame count guard for animated GIF decode
)

var (
	// ErrInvalidMediaArtifact reports that downloaded bytes were empty, truncated,
	// corrupt, or failed capability-specific media container/frame validation.
	ErrInvalidMediaArtifact = errors.New("comfyui: downloaded artifact failed media validation")

	// ErrInvalidVideoArtifact reports that downloaded bytes failed video.generate
	// container/track/frame or animated multi-frame validation.
	ErrInvalidVideoArtifact = errors.New("comfyui: downloaded artifact is not a valid video")
)

// SniffMediaMagic detects supported media magic bytes for capabilityContract:
//   - image.generate (or empty default): PNG, JPEG, WebP, GIF
//   - video.generate: MP4 (ISO BMFF ftyp), WebM (EBML), animated GIF, animated WebP
//
// Static-only image formats (PNG, JPEG) are rejected immediately for video.generate.
func SniffMediaMagic(capabilityContract string, header []byte) (string, error) {
	contract := strings.TrimSpace(capabilityContract)
	if contract == "" || contract == aicapabilities.ImageGenerate {
		mime, err := SniffImageMagic(header)
		if err != nil {
			return "", fmt.Errorf("%w: %w", ErrInvalidMediaArtifact, err)
		}
		return mime, nil
	}
	if contract != aicapabilities.VideoGenerate {
		return "", fmt.Errorf("%w: unsupported capability contract %q", ErrInvalidMediaArtifact, contract)
	}
	if len(header) == 0 {
		return "", fmt.Errorf("%w: %w: empty payload", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact)
	}

	// ISO BMFF / MP4:
	//   - 32-bit box: [size32]["ftyp"][major_brand][minor_version][compatible_brands...]
	//   - 64-bit box: [1]["ftyp"][largesize64][major_brand][minor_version][compatible_brands...]
	if len(header) >= 12 && bytes.Equal(header[4:8], []byte("ftyp")) {
		boxSize := binary.BigEndian.Uint32(header[:4])
		var (
			payloadStart int
			boxEnd       int
		)
		if boxSize == 1 {
			if len(header) < 24 {
				return "", fmt.Errorf("%w: %w: truncated 64-bit MP4 ftyp header", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact)
			}
			largeSize := binary.BigEndian.Uint64(header[8:16])
			if largeSize < 24 || largeSize > 64*1024+16 {
				return "", fmt.Errorf("%w: %w: malformed 64-bit MP4 ftyp header", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact)
			}
			payloadStart = 16
			if largeSize < uint64(len(header)) {
				boxEnd = int(largeSize)
			} else {
				boxEnd = len(header)
			}
		} else if boxSize >= 12 {
			payloadStart = 8
			if int(boxSize) < len(header) {
				boxEnd = int(boxSize)
			} else {
				boxEnd = len(header)
			}
		} else {
			return "", fmt.Errorf("%w: %w: malformed MP4 ftyp header", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact)
		}
		if err := validateMP4FtypBrands(header[payloadStart:boxEnd]); err != nil {
			return "", fmt.Errorf("%w: %w: %w", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact, err)
		}
		return "video/mp4", nil
	}

	// WebM / EBML: 1A 45 DF A3 (full DocType == "webm" check runs in verifyWebMStream)
	if len(header) >= 4 && bytes.Equal(header[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}) {
		return "video/webm", nil
	}

	// Animated WebP: RIFF....WEBP (multi-frame VP8X/ANIM/ANMF check runs in verifyAnimatedWebPStream)
	if len(header) >= 12 && bytes.Equal(header[:4], []byte("RIFF")) && bytes.Equal(header[8:12], []byte("WEBP")) {
		return "image/webp", nil
	}

	// Animated GIF: GIF87a / GIF89a (frame count > 1 check runs in verifyAnimatedGIFStream)
	if len(header) >= 6 && (bytes.Equal(header[:6], []byte("GIF87a")) || bytes.Equal(header[:6], []byte("GIF89a"))) {
		return "image/gif", nil
	}

	// Explicitly reject static-only image formats and arbitrary payloads for video.generate.
	if imgMime, err := SniffImageMagic(header); err == nil {
		return "", fmt.Errorf("%w: %w: static %s output is not a valid video", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact, imgMime)
	}
	return "", fmt.Errorf("%w: %w: unrecognized video header magic bytes", ErrInvalidMediaArtifact, ErrInvalidVideoArtifact)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// ValidateAndStreamMediaArtifact validates downloaded ComfyUI media bytes against
// capabilityContract, optional expectedMimeType, and maxBytes budget while
// streaming into sink.
//
//   - image.generate: preserves strict Go image.DecodeConfig + image.Decode checks.
//   - video.generate: verifies a real video track with non-zero dimensions,
//     finite positive duration, and non-empty frames (MP4 moov/trak/mdia/hdlr=vide
//   - tkhd/stsz/mvhd/mdat or WebM EBML TrackType=1 + PixelWidth/Height + Cluster
//     video blocks), OR an animated multi-frame GIF/WebP (frame count > 1).
//     Audio-only MP4/WebM, static single-frame images, and truncated/corrupt files
//     are rejected with REJECTION_LAYER_WIRE_DECODE before the sink sees EOF.
func ValidateAndStreamMediaArtifact(
	ctx context.Context,
	capabilityContract string,
	body io.Reader,
	sizeHint int64,
	outputSlot string,
	expectedMimeType string,
	maxBytes int64,
	sink externalexec.ArtifactSink,
) (externalexec.CollectedArtifact, error) {
	contract := strings.TrimSpace(capabilityContract)
	if contract == "" {
		contract = aicapabilities.ImageGenerate
	}
	if contract != aicapabilities.ImageGenerate && contract != aicapabilities.VideoGenerate {
		return externalexec.CollectedArtifact{}, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.ConfigOrRouting,
				Dialect: "comfyui.workflow",
				Field:   "capability_contract",
			},
			fmt.Sprintf("unsupported ComfyUI output capability contract %q", contract),
		)
	}

	sentinel := ErrInvalidImageArtifact
	if contract == aicapabilities.VideoGenerate {
		sentinel = ErrInvalidVideoArtifact
	}
	wrapMediaInvalid := func(grpcCode codes.Code, msg string, cause error) error {
		var joined error
		if cause != nil {
			if errors.Is(cause, ErrInvalidMediaArtifact) && errors.Is(cause, sentinel) {
				joined = cause
			} else if errors.Is(cause, sentinel) {
				joined = fmt.Errorf("%w: %w", ErrInvalidMediaArtifact, cause)
			} else {
				joined = fmt.Errorf("%w: %w: %v", ErrInvalidMediaArtifact, sentinel, cause)
			}
		} else {
			joined = fmt.Errorf("%w: %w", ErrInvalidMediaArtifact, sentinel)
		}
		return aidiagnostic.Wrap(
			grpcCode,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.WireDecode,
				Dialect: "comfyui.workflow",
				Field:   "output",
			},
			msg,
			joined,
		)
	}

	if body == nil {
		return externalexec.CollectedArtifact{}, wrapMediaInvalid(codes.Internal, "downloaded media stream is nil", nil)
	}
	if sink == nil {
		return externalexec.CollectedArtifact{}, grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			grpcerr.ReasonOptions{Message: "artifact sink is required"},
		)
	}
	if maxBytes <= 0 {
		maxBytes = effectiveMaxArtifactBytes(0, contract)
	}
	if sizeHint > maxBytes {
		return externalexec.CollectedArtifact{}, grpcerr.WrapWithReasonCode(
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			ErrArtifactTooLarge,
			grpcerr.ReasonOptions{Message: "downloaded media artifact exceeds maximum allowed byte budget"},
		)
	}

	sniffLen := mediaMagicSniffBytes
	if int64(sniffLen) > maxBytes {
		sniffLen = int(maxBytes)
	}
	headerBuf := make([]byte, sniffLen)
	n, readErr := io.ReadFull(body, headerBuf)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		_, _, _, wrapped := sanitizeTransportError(readErr, "downloaded media artifact header read")
		return externalexec.CollectedArtifact{}, wrapped
	}
	header := headerBuf[:n]
	if len(header) == 0 {
		return externalexec.CollectedArtifact{}, wrapMediaInvalid(codes.Internal, "downloaded media artifact is empty", nil)
	}
	if int64(len(header)) > maxBytes {
		return externalexec.CollectedArtifact{}, grpcerr.WrapWithReasonCode(
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			ErrArtifactTooLarge,
			grpcerr.ReasonOptions{Message: "downloaded media artifact exceeds maximum allowed byte budget"},
		)
	}

	detectedMime, err := SniffMediaMagic(contract, header)
	if err != nil {
		msg := "downloaded output failed image format validation"
		if contract == aicapabilities.VideoGenerate {
			msg = "downloaded output failed video format validation"
		}
		return externalexec.CollectedArtifact{}, wrapMediaInvalid(codes.Internal, msg, err)
	}

	if err := matchExpectedMediaMime(contract, expectedMimeType, detectedMime); err != nil {
		return externalexec.CollectedArtifact{}, wrapMediaInvalid(
			codes.Internal,
			"downloaded output MIME type does not match expected media output",
			err,
		)
	}

	var combined io.Reader
	if errors.Is(readErr, io.EOF) || errors.Is(readErr, io.ErrUnexpectedEOF) {
		combined = bytes.NewReader(header)
	} else {
		combined = io.MultiReader(bytes.NewReader(header), body)
	}

	budgeted := &budgetedReader{
		src:      combined,
		maxBytes: maxBytes,
	}

	// Verify full media structure while streaming into custody. Only a complete,
	// valid media stream closes the writer without error, allowing sink publication.
	reader, writer := io.Pipe()
	verified := make(chan error, 1)
	go func() {
		tee := io.TeeReader(budgeted, writer)
		var verifyErr error
		switch contract {
		case aicapabilities.ImageGenerate:
			verifyErr = verifyImageStream(tee)
		case aicapabilities.VideoGenerate:
			verifyErr = verifyVideoStream(detectedMime, tee)
		}
		if verifyErr == nil {
			_, verifyErr = io.Copy(io.Discard, tee)
		}
		if verifyErr == nil && sizeHint >= 0 && budgeted.readBytes != sizeHint {
			verifyErr = io.ErrUnexpectedEOF
		}
		if verifyErr != nil && !errors.Is(verifyErr, ErrArtifactTooLarge) && !errors.Is(verifyErr, io.ErrClosedPipe) {
			msg := "invalid or truncated Comfy image"
			if contract == aicapabilities.VideoGenerate {
				msg = "invalid, static, audio-only, or truncated Comfy video"
			}
			verifyErr = wrapMediaInvalid(codes.DataLoss, msg, verifyErr)
		}
		_ = writer.CloseWithError(verifyErr)
		verified <- verifyErr
	}()

	artifact, putErr := sink.PutStream(ctx, outputSlot, detectedMime, reader, sizeHint)
	_ = reader.CloseWithError(putErr)
	if verifyErr := <-verified; verifyErr != nil && (putErr == nil || errors.Is(verifyErr, ErrInvalidMediaArtifact) || errors.Is(verifyErr, ErrInvalidImageArtifact) || errors.Is(verifyErr, ErrInvalidVideoArtifact)) {
		putErr = verifyErr
	}
	if putErr != nil {
		if errors.Is(putErr, ErrArtifactTooLarge) || budgeted.exceeded {
			return externalexec.CollectedArtifact{}, grpcerr.WrapWithReasonCode(
				codes.ResourceExhausted,
				runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				ErrArtifactTooLarge,
				grpcerr.ReasonOptions{Message: "downloaded media artifact exceeded maximum allowed byte budget"},
			)
		}
		return externalexec.CollectedArtifact{}, putErr
	}
	if budgeted.exceeded {
		return externalexec.CollectedArtifact{}, grpcerr.WrapWithReasonCode(
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			ErrArtifactTooLarge,
			grpcerr.ReasonOptions{Message: "downloaded media artifact exceeded maximum allowed byte budget"},
		)
	}
	if budgeted.readBytes <= 0 && artifact.SizeBytes <= 0 {
		return externalexec.CollectedArtifact{}, wrapMediaInvalid(codes.Internal, "collected media artifact is empty", nil)
	}
	if artifact.MimeType == "" {
		artifact.MimeType = detectedMime
	}
	if artifact.OutputSlot == "" {
		artifact.OutputSlot = outputSlot
	}
	if artifact.SizeBytes <= 0 {
		artifact.SizeBytes = budgeted.readBytes
	}
	return artifact, nil
}

func matchExpectedMediaMime(contract, expectedMimeType, detectedMime string) error {
	expected := strings.ToLower(strings.TrimSpace(expectedMimeType))
	if expected == "" {
		return nil
	}
	if contract == aicapabilities.ImageGenerate {
		if expected == "image/*" || expected == detectedMime {
			return nil
		}
		return fmt.Errorf("expected %q, got %q", expected, detectedMime)
	}
	// video.generate
	switch expected {
	case "video/*":
		if detectedMime == "video/mp4" || detectedMime == "video/webm" {
			return nil
		}
	case "image/*":
		if detectedMime == "image/gif" || detectedMime == "image/webp" {
			return nil
		}
	default:
		if expected == detectedMime {
			return nil
		}
	}
	return fmt.Errorf("expected %q, got %q", expected, detectedMime)
}

func verifyImageStream(r io.Reader) error {
	var prefix bytes.Buffer
	cfg, _, err := image.DecodeConfig(io.TeeReader(r, &prefix))
	if err != nil {
		return err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width) > (64<<20)/int64(cfg.Height) {
		return errors.New("invalid image dimensions")
	}
	_, _, err = image.Decode(io.MultiReader(&prefix, r))
	return err
}

func verifyVideoStream(detectedMime string, r io.Reader) error {
	switch detectedMime {
	case "video/mp4":
		return verifyMP4VideoStream(r)
	case "video/webm":
		return verifyWebMVideoStream(r)
	case "image/gif":
		return verifyAnimatedGIFStream(r)
	case "image/webp":
		return verifyAnimatedWebPStream(r)
	default:
		return fmt.Errorf("unsupported video output MIME type %q", detectedMime)
	}
}

// --- Animated GIF multi-frame verification ---

func verifyAnimatedGIFStream(r io.Reader) error {
	var prefix bytes.Buffer
	cfg, err := gif.DecodeConfig(io.TeeReader(r, &prefix))
	if err != nil {
		return fmt.Errorf("decode gif config: %w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width) > maxAnimatedGIFPixels/int64(cfg.Height) {
		return errors.New("invalid gif dimensions")
	}
	budgeted := newGIFPixelBudgetReader(
		io.MultiReader(&prefix, r),
		maxAnimatedGIFPixels,
		maxAnimatedGIFTotalPixels,
		maxAnimatedGIFFrames,
	)
	decoded, err := gif.DecodeAll(budgeted)
	if err != nil {
		return fmt.Errorf("decode animated gif: %w", err)
	}
	if len(decoded.Image) <= 1 {
		return fmt.Errorf("static single-frame gif (frames=%d) is not a valid animated video", len(decoded.Image))
	}
	var decodedTotalPixels int64
	for i, frame := range decoded.Image {
		if frame == nil || frame.Bounds().Dx() <= 0 || frame.Bounds().Dy() <= 0 {
			return fmt.Errorf("gif frame %d has invalid dimensions", i)
		}
		framePixels := int64(frame.Bounds().Dx()) * int64(frame.Bounds().Dy())
		decodedTotalPixels += framePixels
		if decodedTotalPixels > maxAnimatedGIFTotalPixels {
			return fmt.Errorf("animated gif exceeds maximum cumulative decoded pixel cap (%d)", maxAnimatedGIFTotalPixels)
		}
	}
	return nil
}

type gifScanState int

const (
	gifScanHeader gifScanState = iota
	gifScanLSD
	gifScanSkipBytes
	gifScanBlockStart
	gifScanExtLabel
	gifScanSubBlockLen
	gifScanSubBlockData
	gifScanImgDesc
	gifScanLZWMinCode
	gifScanDone
)

// gifPixelBudgetReader incrementally validates GIF89a framing and enforces a
// strict per-frame and cumulative decoded pixel cap BEFORE gif.DecodeAll
// allocates per-frame image buffers (preventing OOM DoS on crafted multi-frame GIFs).
type gifPixelBudgetReader struct {
	src            io.Reader
	maxFramePixels int64
	maxTotalPixels int64
	maxFrames      int

	state         gifScanState
	nextState     gifScanState
	buf           [9]byte
	bufPos        int
	bufNeed       int
	skipRemaining int
	frameCount    int
	totalPixels   int64
}

func newGIFPixelBudgetReader(src io.Reader, maxFramePixels, maxTotalPixels int64, maxFrames int) *gifPixelBudgetReader {
	return &gifPixelBudgetReader{
		src:            src,
		maxFramePixels: maxFramePixels,
		maxTotalPixels: maxTotalPixels,
		maxFrames:      maxFrames,
		state:          gifScanHeader,
		bufNeed:        6,
	}
}

func (g *gifPixelBudgetReader) Read(p []byte) (int, error) {
	n, readErr := g.src.Read(p)
	if n > 0 {
		if err := g.inspect(p[:n]); err != nil {
			return 0, err
		}
	}
	return n, readErr
}

func (g *gifPixelBudgetReader) inspect(data []byte) error {
	i := 0
	for i < len(data) {
		switch g.state {
		case gifScanDone:
			return nil

		case gifScanHeader:
			copied := copy(g.buf[g.bufPos:g.bufNeed], data[i:])
			g.bufPos += copied
			i += copied
			if g.bufPos == g.bufNeed {
				g.state = gifScanLSD
				g.bufPos = 0
				g.bufNeed = 7
			}

		case gifScanLSD:
			copied := copy(g.buf[g.bufPos:g.bufNeed], data[i:])
			g.bufPos += copied
			i += copied
			if g.bufPos == g.bufNeed {
				packed := g.buf[4]
				if packed&0x80 != 0 {
					gctEntries := 1 << (uint(packed&0x07) + 1)
					g.skipRemaining = 3 * gctEntries
					g.state = gifScanSkipBytes
					g.nextState = gifScanBlockStart
				} else {
					g.state = gifScanBlockStart
				}
				g.bufPos = 0
			}

		case gifScanSkipBytes:
			avail := len(data) - i
			if avail >= g.skipRemaining {
				i += g.skipRemaining
				g.skipRemaining = 0
				g.state = g.nextState
			} else {
				g.skipRemaining -= avail
				i = len(data)
			}

		case gifScanBlockStart:
			b := data[i]
			i++
			switch b {
			case 0x21: // Extension Introducer
				g.state = gifScanExtLabel
			case 0x2C: // Image Descriptor
				g.state = gifScanImgDesc
				g.bufPos = 0
				g.bufNeed = 9
			case 0x3B: // Trailer
				g.state = gifScanDone
			default:
				// Let gif.DecodeAll report malformed block framing.
				g.state = gifScanDone
			}

		case gifScanExtLabel:
			i++ // consume extension label byte
			g.state = gifScanSubBlockLen

		case gifScanSubBlockLen:
			subLen := int(data[i])
			i++
			if subLen == 0 {
				g.state = gifScanBlockStart
			} else {
				g.skipRemaining = subLen
				g.state = gifScanSubBlockData
			}

		case gifScanSubBlockData:
			avail := len(data) - i
			if avail >= g.skipRemaining {
				i += g.skipRemaining
				g.skipRemaining = 0
				g.state = gifScanSubBlockLen
			} else {
				g.skipRemaining -= avail
				i = len(data)
			}

		case gifScanImgDesc:
			copied := copy(g.buf[g.bufPos:g.bufNeed], data[i:])
			g.bufPos += copied
			i += copied
			if g.bufPos == g.bufNeed {
				w := int64(binary.LittleEndian.Uint16(g.buf[4:6]))
				h := int64(binary.LittleEndian.Uint16(g.buf[6:8]))
				g.frameCount++
				if g.frameCount > g.maxFrames {
					return fmt.Errorf("animated gif exceeds maximum frame count (%d)", g.maxFrames)
				}
				if w <= 0 || h <= 0 || w > g.maxFramePixels/h {
					return errors.New("animated gif frame has invalid dimensions")
				}
				framePixels := w * h
				if g.totalPixels > g.maxTotalPixels-framePixels {
					return fmt.Errorf("animated gif exceeds maximum cumulative decoded pixel cap (%d)", g.maxTotalPixels)
				}
				g.totalPixels += framePixels

				packed := g.buf[8]
				g.bufPos = 0
				if packed&0x80 != 0 {
					lctEntries := 1 << (uint(packed&0x07) + 1)
					g.skipRemaining = 3 * lctEntries
					g.state = gifScanSkipBytes
					g.nextState = gifScanLZWMinCode
				} else {
					g.state = gifScanLZWMinCode
				}
			}

		case gifScanLZWMinCode:
			i++ // consume LZW minimum code size byte
			g.state = gifScanSubBlockLen
		}
	}
	return nil
}

// --- Animated WebP multi-frame RIFF container verification ---

func verifyAnimatedWebPStream(r io.Reader) error {
	var riffHdr [12]byte
	if _, err := io.ReadFull(r, riffHdr[:]); err != nil {
		return fmt.Errorf("read webp header: %w", err)
	}
	if !bytes.Equal(riffHdr[0:4], []byte("RIFF")) || !bytes.Equal(riffHdr[8:12], []byte("WEBP")) {
		return errors.New("invalid webp RIFF signature")
	}
	riffSize := binary.LittleEndian.Uint32(riffHdr[4:8])
	if riffSize < 4 {
		return errors.New("invalid webp RIFF size")
	}

	remaining := int64(riffSize) - 4
	var (
		sawVP8X         bool
		vp8xAnimFlag    bool
		canvasW         uint32
		canvasH         uint32
		sawANIM         bool
		anmfCount       int
		totalDurationMs uint64
	)

	for remaining > 0 {
		if remaining < 8 {
			return errors.New("truncated webp chunk header")
		}
		var chunkHdr [8]byte
		if _, err := io.ReadFull(r, chunkHdr[:]); err != nil {
			return fmt.Errorf("read webp chunk header: %w", err)
		}
		remaining -= 8

		fourCC := string(chunkHdr[0:4])
		chunkSize := binary.LittleEndian.Uint32(chunkHdr[4:8])
		paddedSize := int64(chunkSize) + int64(chunkSize&1)
		if paddedSize > remaining {
			return fmt.Errorf("webp chunk %q exceeds RIFF container bounds", fourCC)
		}

		switch fourCC {
		case "VP8X":
			if chunkSize != 10 {
				return fmt.Errorf("invalid webp VP8X chunk size %d", chunkSize)
			}
			var payload [10]byte
			if _, err := io.ReadFull(r, payload[:]); err != nil {
				return fmt.Errorf("read webp VP8X: %w", err)
			}
			sawVP8X = true
			vp8xAnimFlag = (payload[0] & 0x02) != 0
			canvasW = uint24LE(payload[4:7]) + 1
			canvasH = uint24LE(payload[7:10]) + 1
			if canvasW == 0 || canvasH == 0 {
				return errors.New("webp VP8X has zero canvas dimensions")
			}
			if !vp8xAnimFlag {
				return errors.New("static non-animated extended webp is not a valid video")
			}

		case "ANIM":
			if chunkSize != 6 {
				return fmt.Errorf("invalid webp ANIM chunk size %d", chunkSize)
			}
			var payload [6]byte
			if _, err := io.ReadFull(r, payload[:]); err != nil {
				return fmt.Errorf("read webp ANIM: %w", err)
			}
			sawANIM = true

		case "ANMF":
			if !sawVP8X || !vp8xAnimFlag {
				return errors.New("webp ANMF chunk encountered without animated VP8X header")
			}
			if chunkSize < 16 {
				return fmt.Errorf("truncated webp ANMF chunk (%d bytes)", chunkSize)
			}
			frameDur, err := verifyWebPANMFChunk(io.LimitReader(r, int64(chunkSize)), int64(chunkSize))
			if err != nil {
				return err
			}
			anmfCount++
			totalDurationMs += uint64(frameDur)

		case "VP8 ", "VP8L":
			return errors.New("static single-frame webp is not a valid animated video")

		default:
			if _, err := io.CopyN(io.Discard, r, int64(chunkSize)); err != nil {
				return fmt.Errorf("read webp chunk %q: %w", fourCC, err)
			}
		}

		if chunkSize&1 == 1 {
			var pad [1]byte
			if _, err := io.ReadFull(r, pad[:]); err != nil {
				return fmt.Errorf("read webp chunk pad byte: %w", err)
			}
		}
		remaining -= paddedSize
	}

	// Ensure no trailing corrupt garbage follows the RIFF container.
	var extra [1]byte
	if n, err := r.Read(extra[:]); n > 0 || (err != nil && !errors.Is(err, io.EOF)) {
		return errors.New("unexpected trailing bytes after webp RIFF container")
	}

	if !sawVP8X || !vp8xAnimFlag || !sawANIM {
		return errors.New("webp missing animated VP8X/ANIM metadata")
	}
	if anmfCount <= 1 {
		return fmt.Errorf("static single-frame animated webp (frames=%d) requires >1 frames", anmfCount)
	}
	if totalDurationMs == 0 {
		return errors.New("animated webp has zero total frame duration")
	}
	return nil
}

func verifyWebPANMFChunk(r io.Reader, totalLen int64) (uint32, error) {
	var hdr [16]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, fmt.Errorf("read webp ANMF header: %w", err)
	}
	frameW := uint24LE(hdr[6:9]) + 1
	frameH := uint24LE(hdr[9:12]) + 1
	frameDur := uint24LE(hdr[12:15])
	if frameW == 0 || frameH == 0 {
		return 0, errors.New("webp ANMF frame has zero dimensions")
	}

	rem := totalLen - 16
	hasImageBitstream := false
	for rem > 0 {
		if rem < 8 {
			return 0, errors.New("truncated webp ANMF sub-chunk header")
		}
		var subHdr [8]byte
		if _, err := io.ReadFull(r, subHdr[:]); err != nil {
			return 0, fmt.Errorf("read webp ANMF sub-chunk header: %w", err)
		}
		rem -= 8

		subCC := string(subHdr[0:4])
		subSize := binary.LittleEndian.Uint32(subHdr[4:8])
		subPadded := int64(subSize) + int64(subSize&1)
		if subPadded > rem {
			return 0, fmt.Errorf("webp ANMF sub-chunk %q exceeds ANMF bounds", subCC)
		}

		switch subCC {
		case "VP8 ", "VP8L":
			if subSize == 0 {
				return 0, fmt.Errorf("empty webp ANMF %q bitstream", subCC)
			}
			if err := verifyWebPFrameBitstream(subCC, subSize, io.LimitReader(r, int64(subSize)), int(frameW), int(frameH)); err != nil {
				return 0, err
			}
			hasImageBitstream = true
		default:
			if _, err := io.CopyN(io.Discard, r, int64(subSize)); err != nil {
				return 0, fmt.Errorf("read webp ANMF sub-chunk %q: %w", subCC, err)
			}
		}

		if subSize&1 == 1 {
			var pad [1]byte
			if _, err := io.ReadFull(r, pad[:]); err != nil {
				return 0, fmt.Errorf("read webp ANMF sub-chunk pad: %w", err)
			}
		}
		rem -= subPadded
	}
	if !hasImageBitstream {
		return 0, errors.New("webp ANMF frame missing VP8/VP8L bitstream")
	}
	return frameDur, nil
}

func verifyWebPFrameBitstream(fourCC string, chunkSize uint32, body io.Reader, expectedW, expectedH int) error {
	// Wrap the single VP8/VP8L chunk inside a synthetic RIFF WEBP header so
	// golang.org/x/image/webp.DecodeConfig validates the real bitstream header
	// and dimensions in constant memory, then drain remaining bytes to catch truncation.
	if uint64(chunkSize) > math.MaxUint32-12 {
		return errors.New("webp frame chunk size overflow")
	}
	var synth [20]byte
	copy(synth[0:4], "RIFF")
	binary.LittleEndian.PutUint32(synth[4:8], 4+8+chunkSize)
	copy(synth[8:12], "WEBP")
	copy(synth[12:16], fourCC)
	binary.LittleEndian.PutUint32(synth[16:20], chunkSize)

	counting := &countingReader{r: body}
	cfg, err := webp.DecodeConfig(io.MultiReader(bytes.NewReader(synth[:]), counting))
	if err != nil {
		return fmt.Errorf("invalid webp ANMF %q frame bitstream: %w", fourCC, err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width != expectedW || cfg.Height != expectedH {
		return fmt.Errorf("webp ANMF %q frame dimensions %dx%d do not match header %dx%d", fourCC, cfg.Width, cfg.Height, expectedW, expectedH)
	}
	left := int64(chunkSize) - counting.n
	if left > 0 {
		if _, err := io.CopyN(io.Discard, counting, left); err != nil {
			return fmt.Errorf("truncated webp ANMF %q bitstream: %w", fourCC, err)
		}
	}
	return nil
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

func uint24LE(b []byte) uint32 {
	return uint32(b[0]) | (uint32(b[1]) << 8) | (uint32(b[2]) << 16)
}

func isPrintableASCII4(b []byte) bool {
	if len(b) != 4 {
		return false
	}
	for _, c := range b {
		if c < 0x20 || c > 0x7E {
			return false
		}
	}
	return true
}

// --- MP4 (ISO/IEC 14496-12) streaming container & video-track verification ---

type mp4TrackInfo struct {
	trackID           uint32
	hasTKHD           bool
	tkhdWidthPx       uint32
	tkhdHeightPx      uint32
	tkhdDuration      uint64
	tkhdIndeterminate bool
	hasMDHD           bool
	mdhdTimescale     uint32
	mdhdDuration      uint64
	mdhdIndeterminate bool
	handlerType       string
	stsdEntryCount    uint32
	hasSTSZ           bool
	stszSampleCount   uint32
	stszTotalBytes    uint64
	sttsDuration      uint64
}

type mp4FragTrackStats struct {
	sampleCount   uint64
	totalBytes    uint64
	totalDuration uint64
}

type mp4ParseState struct {
	sawFtyp           bool
	sawMoov           bool
	hasValidMVHD      bool
	mvhdTimescale     uint32
	mvhdDuration      uint64
	mvhdIndeterminate bool
	hasMVEX           bool
	mehdDuration      uint64
	trexDefaults      map[uint32]mp4TrexDefault
	tracks            []mp4TrackInfo
	moofSamples       map[uint32]*mp4FragTrackStats
	totalMdatBytes    uint64
}

type mp4TrexDefault struct {
	defaultSampleDuration uint32
	defaultSampleSize     uint32
}

func isStaticISOBMFFImageBrand(b string) bool {
	switch b {
	case "avif", "avis", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs",
		"mif1", "msf1", "miaf", "jp2 ", "jpx ", "jpm ", "jxl ", "crx ":
		return true
	default:
		return false
	}
}

func isAudioOnlyISOBMFFBrand(b string) bool {
	switch b {
	case "M4A ", "m4a ", "M4B ", "m4b ", "M4P ", "m4p ":
		return true
	default:
		return false
	}
}

func isStandardMP4VideoBrand(b string) bool {
	switch b {
	case "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso8", "iso9",
		"mp41", "mp42", "avc1", "hvc1", "hev1", "av01", "vp09",
		"M4V ", "m4v ", "dash", "cmfc", "f4v ", "msdh", "msix",
		"3gp4", "3gp5", "3gp6", "3g2a", "mp71", "mp4v", "dby1":
		return true
	default:
		return false
	}
}

func isMP4CompatibleAnchorBrand(b string) bool {
	switch b {
	case "isom", "iso2", "mp41", "mp42", "avc1", "hvc1", "hev1", "av01", "M4V ", "m4v ", "dash", "cmfc":
		return true
	default:
		return false
	}
}

func validateMP4FtypBrands(ftypData []byte) error {
	if len(ftypData) < 4 {
		return errors.New("mp4 ftyp major brand is truncated")
	}
	brand := ftypData[:4]
	if !isPrintableASCII4(brand) {
		return errors.New("mp4 ftyp major brand is invalid")
	}
	major := string(brand)
	if major == "qt  " {
		return errors.New("quicktime .mov container (ftyp qt) is not admitted as video/mp4")
	}
	if isStaticISOBMFFImageBrand(major) {
		return fmt.Errorf("static ISOBMFF image brand %q is not a video/mp4 container", major)
	}
	if isAudioOnlyISOBMFFBrand(major) {
		return fmt.Errorf("audio-only ISOBMFF brand %q is not a video/mp4 container", major)
	}

	// Uniformly scan compatible brands so any static-image compatible brand
	// fails closed and any standard MP4 container brand (including hvc1/hev1,
	// iso7, Dolby Vision dvh1, etc.) backed by standard MP4 compatible brands
	// is admitted cleanly alongside actual moov/video track verification.
	hasMP4Compat := false
	for off := 8; off+4 <= len(ftypData); off += 4 {
		compatBytes := ftypData[off : off+4]
		if bytes.Equal(compatBytes, []byte{0, 0, 0, 0}) {
			continue
		}
		if !isPrintableASCII4(compatBytes) {
			return errors.New("mp4 ftyp compatible brand is invalid")
		}
		compat := string(compatBytes)
		if isStaticISOBMFFImageBrand(compat) {
			return fmt.Errorf("ISOBMFF container with static image compatible brand %q is not a video/mp4 container", compat)
		}
		if isMP4CompatibleAnchorBrand(compat) {
			hasMP4Compat = true
		}
	}

	if isStandardMP4VideoBrand(major) || hasMP4Compat {
		return nil
	}
	return fmt.Errorf("unsupported ISOBMFF major brand %q without valid MP4 compatible brand", major)
}

func verifyMP4VideoStream(r io.Reader) error {
	state := mp4ParseState{
		trexDefaults: make(map[uint32]mp4TrexDefault),
		moofSamples:  make(map[uint32]*mp4FragTrackStats),
	}

	boxIndex := 0
	for {
		boxType, payloadSize, toEOF, err := readMP4TopBoxHeader(r)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("mp4 box header: %w", err)
		}

		if boxIndex == 0 {
			if boxType != "ftyp" {
				return fmt.Errorf("mp4 must begin with ftyp box, got %q", boxType)
			}
			if toEOF || payloadSize < 8 || payloadSize > 64*1024 || (payloadSize-8)%4 != 0 {
				return errors.New("mp4 ftyp box has invalid size")
			}
			ftypData := make([]byte, payloadSize)
			if _, err := io.ReadFull(r, ftypData); err != nil {
				return fmt.Errorf("mp4 truncated ftyp box: %w", err)
			}
			if err := validateMP4FtypBrands(ftypData); err != nil {
				return err
			}
			state.sawFtyp = true
			boxIndex++
			continue
		}
		boxIndex++

		switch boxType {
		case "moov":
			if state.sawMoov {
				return errors.New("mp4 contains duplicate moov box")
			}
			if toEOF || payloadSize <= 0 || payloadSize > maxMP4MetaBoxBytes {
				return errors.New("mp4 moov box has invalid size")
			}
			buf := make([]byte, payloadSize)
			if _, err := io.ReadFull(r, buf); err != nil {
				return fmt.Errorf("mp4 truncated moov box: %w", err)
			}
			if err := parseMP4Moov(buf, &state); err != nil {
				return err
			}
			state.sawMoov = true

		case "moof":
			if toEOF || payloadSize <= 0 || payloadSize > maxMP4MetaBoxBytes {
				return errors.New("mp4 moof box has invalid size")
			}
			buf := make([]byte, payloadSize)
			if _, err := io.ReadFull(r, buf); err != nil {
				return fmt.Errorf("mp4 truncated moof box: %w", err)
			}
			if err := parseMP4Moof(buf, &state); err != nil {
				return err
			}

		case "mdat":
			if toEOF {
				n, err := io.Copy(io.Discard, r)
				if err != nil {
					return fmt.Errorf("mp4 read mdat: %w", err)
				}
				state.totalMdatBytes += uint64(n)
				goto doneBoxes
			}
			n, err := io.CopyN(io.Discard, r, payloadSize)
			if err != nil {
				return fmt.Errorf("mp4 truncated mdat box: %w", err)
			}
			state.totalMdatBytes += uint64(n)

		default:
			if toEOF {
				if _, err := io.Copy(io.Discard, r); err != nil {
					return fmt.Errorf("mp4 read box %q: %w", boxType, err)
				}
				goto doneBoxes
			}
			if payloadSize > 0 {
				if _, err := io.CopyN(io.Discard, r, payloadSize); err != nil {
					return fmt.Errorf("mp4 truncated box %q: %w", boxType, err)
				}
			}
		}
	}

doneBoxes:
	if !state.sawFtyp || !state.sawMoov {
		return errors.New("mp4 missing required ftyp or moov box")
	}
	if !state.hasValidMVHD || state.mvhdTimescale == 0 {
		return errors.New("mp4 missing valid mvhd movie header")
	}

	var videoTrackFound bool
	var validVideoTrack bool
	var lastVideoReason string

	for _, tr := range state.tracks {
		if tr.handlerType != "vide" {
			continue
		}
		videoTrackFound = true

		if !tr.hasTKHD || tr.trackID == 0 || tr.tkhdWidthPx == 0 || tr.tkhdHeightPx == 0 {
			lastVideoReason = "mp4 video track has missing or zero tkhd dimensions"
			continue
		}
		if !tr.hasMDHD || tr.mdhdTimescale == 0 {
			lastVideoReason = "mp4 video track has missing or invalid mdhd header"
			continue
		}
		if tr.stsdEntryCount == 0 {
			lastVideoReason = "mp4 video track has empty stsd sample descriptions"
			continue
		}

		// Standard non-fragmented MP4 video track check: non-zero stsz samples + mvhd/track finite duration + mdat payload.
		if tr.hasSTSZ && tr.stszSampleCount > 0 && tr.stszTotalBytes > 0 {
			hasFiniteMovieDuration := state.mvhdDuration > 0 && !state.mvhdIndeterminate
			hasFiniteTrackDuration := (tr.mdhdDuration > 0 && !tr.mdhdIndeterminate) ||
				(tr.tkhdDuration > 0 && !tr.tkhdIndeterminate) ||
				tr.sttsDuration > 0
			if !hasFiniteMovieDuration {
				lastVideoReason = "mp4 mvhd has zero or indeterminate duration"
				continue
			}
			if !hasFiniteTrackDuration {
				lastVideoReason = "mp4 video track has zero or indeterminate duration"
				continue
			}
			if state.totalMdatBytes < tr.stszTotalBytes {
				lastVideoReason = "mp4 mdat payload is smaller than declared video sample bytes"
				continue
			}
			validVideoTrack = true
			break
		}

		// Fragmented MP4 fallback: moof/traf/trun video samples + mdat payload + finite positive duration.
		if state.hasMVEX {
			if frag := state.moofSamples[tr.trackID]; frag != nil && frag.sampleCount > 0 && frag.totalBytes > 0 {
				hasDuration := (state.mvhdDuration > 0 && !state.mvhdIndeterminate) ||
					state.mehdDuration > 0 ||
					frag.totalDuration > 0 ||
					(tr.mdhdDuration > 0 && !tr.mdhdIndeterminate)
				if !hasDuration {
					lastVideoReason = "fragmented mp4 video track has zero duration"
					continue
				}
				if state.totalMdatBytes < frag.totalBytes {
					lastVideoReason = "fragmented mp4 mdat payload is smaller than declared fragment sample bytes"
					continue
				}
				validVideoTrack = true
				break
			}
		}

		lastVideoReason = "mp4 video track has zero non-empty video frames"
	}

	if !videoTrackFound {
		return errors.New("mp4 contains no vide video track (audio-only or non-video container)")
	}
	if !validVideoTrack {
		if lastVideoReason == "" {
			lastVideoReason = "mp4 video track failed structural verification"
		}
		return errors.New(lastVideoReason)
	}
	return nil
}

func readMP4TopBoxHeader(r io.Reader) (boxType string, payloadSize int64, toEOF bool, err error) {
	var hdr [8]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return "", 0, false, err
	}
	size32 := binary.BigEndian.Uint32(hdr[0:4])
	if !isPrintableASCII4(hdr[4:8]) {
		return "", 0, false, errors.New("non-printable mp4 box type")
	}
	boxType = string(hdr[4:8])

	switch {
	case size32 == 0:
		toEOF = true
	case size32 == 1:
		var large [8]byte
		if _, err := io.ReadFull(r, large[:]); err != nil {
			return "", 0, false, fmt.Errorf("truncated 64-bit box size: %w", err)
		}
		largeSize := binary.BigEndian.Uint64(large[:])
		if largeSize < 16 || largeSize > math.MaxInt64 {
			return "", 0, false, fmt.Errorf("invalid 64-bit box size %d", largeSize)
		}
		payloadSize = int64(largeSize) - 16
	case size32 < 8:
		return "", 0, false, fmt.Errorf("invalid mp4 box size %d", size32)
	default:
		payloadSize = int64(size32) - 8
	}

	if boxType == "uuid" {
		if !toEOF && payloadSize < 16 {
			return "", 0, false, errors.New("invalid mp4 uuid box size")
		}
		var ext [16]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return "", 0, false, fmt.Errorf("truncated mp4 uuid header: %w", err)
		}
		if !toEOF {
			payloadSize -= 16
		}
	}
	return boxType, payloadSize, toEOF, nil
}

func iterMP4ChildBoxes(data []byte, fn func(boxType string, payload []byte) error) error {
	offset := 0
	for offset < len(data) {
		if len(data)-offset < 8 {
			return errors.New("mp4 truncated child box header")
		}
		size32 := binary.BigEndian.Uint32(data[offset : offset+4])
		if !isPrintableASCII4(data[offset+4 : offset+8]) {
			return errors.New("mp4 invalid child box type")
		}
		boxType := string(data[offset+4 : offset+8])
		hdrLen := 8
		var totalSize uint64
		switch {
		case size32 == 0:
			return fmt.Errorf("mp4 child box %q cannot use unbounded size=0", boxType)
		case size32 == 1:
			if len(data)-offset < 16 {
				return fmt.Errorf("mp4 truncated 64-bit child box %q", boxType)
			}
			totalSize = binary.BigEndian.Uint64(data[offset+8 : offset+16])
			hdrLen = 16
			if totalSize < 16 {
				return fmt.Errorf("mp4 invalid 64-bit child box size %d", totalSize)
			}
		case size32 < 8:
			return fmt.Errorf("mp4 invalid child box %q size %d", boxType, size32)
		default:
			totalSize = uint64(size32)
		}

		if totalSize > uint64(len(data)-offset) {
			return fmt.Errorf("mp4 child box %q overflows parent container", boxType)
		}
		payloadStart := offset + hdrLen
		boxEnd := offset + int(totalSize)
		if boxType == "uuid" {
			if boxEnd-payloadStart < 16 {
				return errors.New("mp4 child uuid box truncated")
			}
			payloadStart += 16
		}
		if err := fn(boxType, data[payloadStart:boxEnd]); err != nil {
			return err
		}
		offset = boxEnd
	}
	return nil
}

func parseMP4Moov(data []byte, state *mp4ParseState) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		switch boxType {
		case "mvhd":
			return parseMP4MVHD(payload, state)
		case "trak":
			var tr mp4TrackInfo
			if err := parseMP4Trak(payload, &tr); err != nil {
				return err
			}
			state.tracks = append(state.tracks, tr)
		case "mvex":
			state.hasMVEX = true
			return parseMP4MVEX(payload, state)
		}
		return nil
	})
}

func parseMP4MVHD(payload []byte, state *mp4ParseState) error {
	if len(payload) < 4 {
		return errors.New("mp4 mvhd truncated")
	}
	ver := payload[0]
	switch ver {
	case 0:
		if len(payload) < 100 {
			return errors.New("mp4 mvhd v0 truncated")
		}
		state.mvhdTimescale = binary.BigEndian.Uint32(payload[12:16])
		dur := binary.BigEndian.Uint32(payload[16:20])
		state.mvhdDuration = uint64(dur)
		state.mvhdIndeterminate = dur == math.MaxUint32
		state.hasValidMVHD = true
		return nil
	case 1:
		if len(payload) < 112 {
			return errors.New("mp4 mvhd v1 truncated")
		}
		state.mvhdTimescale = binary.BigEndian.Uint32(payload[20:24])
		dur := binary.BigEndian.Uint64(payload[24:32])
		state.mvhdDuration = dur
		state.mvhdIndeterminate = dur == math.MaxUint64
		state.hasValidMVHD = true
		return nil
	default:
		return fmt.Errorf("mp4 unsupported mvhd version %d", ver)
	}
}

func parseMP4MVEX(data []byte, state *mp4ParseState) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		switch boxType {
		case "mehd":
			if len(payload) < 4 {
				return errors.New("mp4 mehd truncated")
			}
			switch payload[0] {
			case 0:
				if len(payload) < 8 {
					return errors.New("mp4 mehd v0 truncated")
				}
				dur := binary.BigEndian.Uint32(payload[4:8])
				if dur != math.MaxUint32 {
					state.mehdDuration = uint64(dur)
				}
			case 1:
				if len(payload) < 12 {
					return errors.New("mp4 mehd v1 truncated")
				}
				dur := binary.BigEndian.Uint64(payload[4:12])
				if dur != math.MaxUint64 {
					state.mehdDuration = dur
				}
			}
		case "trex":
			if len(payload) < 24 {
				return errors.New("mp4 trex truncated")
			}
			trackID := binary.BigEndian.Uint32(payload[4:8])
			state.trexDefaults[trackID] = mp4TrexDefault{
				defaultSampleDuration: binary.BigEndian.Uint32(payload[12:16]),
				defaultSampleSize:     binary.BigEndian.Uint32(payload[16:20]),
			}
		}
		return nil
	})
}

func parseMP4Trak(data []byte, tr *mp4TrackInfo) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		switch boxType {
		case "tkhd":
			return parseMP4TKHD(payload, tr)
		case "mdia":
			return parseMP4Mdia(payload, tr)
		}
		return nil
	})
}

func parseMP4TKHD(payload []byte, tr *mp4TrackInfo) error {
	if len(payload) < 4 {
		return errors.New("mp4 tkhd truncated")
	}
	ver := payload[0]
	switch ver {
	case 0:
		if len(payload) < 84 {
			return errors.New("mp4 tkhd v0 truncated")
		}
		tr.trackID = binary.BigEndian.Uint32(payload[12:16])
		dur := binary.BigEndian.Uint32(payload[20:24])
		tr.tkhdDuration = uint64(dur)
		tr.tkhdIndeterminate = dur == math.MaxUint32
		tr.tkhdWidthPx = binary.BigEndian.Uint32(payload[76:80]) >> 16
		tr.tkhdHeightPx = binary.BigEndian.Uint32(payload[80:84]) >> 16
		tr.hasTKHD = true
		return nil
	case 1:
		if len(payload) < 96 {
			return errors.New("mp4 tkhd v1 truncated")
		}
		tr.trackID = binary.BigEndian.Uint32(payload[20:24])
		dur := binary.BigEndian.Uint64(payload[28:36])
		tr.tkhdDuration = dur
		tr.tkhdIndeterminate = dur == math.MaxUint64
		tr.tkhdWidthPx = binary.BigEndian.Uint32(payload[88:92]) >> 16
		tr.tkhdHeightPx = binary.BigEndian.Uint32(payload[92:96]) >> 16
		tr.hasTKHD = true
		return nil
	default:
		return fmt.Errorf("mp4 unsupported tkhd version %d", ver)
	}
}

func parseMP4Mdia(data []byte, tr *mp4TrackInfo) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		switch boxType {
		case "mdhd":
			return parseMP4MDHD(payload, tr)
		case "hdlr":
			if len(payload) < 24 {
				return errors.New("mp4 hdlr truncated")
			}
			tr.handlerType = string(payload[8:12])
		case "minf":
			return parseMP4Minf(payload, tr)
		}
		return nil
	})
}

func parseMP4MDHD(payload []byte, tr *mp4TrackInfo) error {
	if len(payload) < 4 {
		return errors.New("mp4 mdhd truncated")
	}
	ver := payload[0]
	switch ver {
	case 0:
		if len(payload) < 24 {
			return errors.New("mp4 mdhd v0 truncated")
		}
		tr.mdhdTimescale = binary.BigEndian.Uint32(payload[12:16])
		dur := binary.BigEndian.Uint32(payload[16:20])
		tr.mdhdDuration = uint64(dur)
		tr.mdhdIndeterminate = dur == math.MaxUint32
		tr.hasMDHD = true
		return nil
	case 1:
		if len(payload) < 36 {
			return errors.New("mp4 mdhd v1 truncated")
		}
		tr.mdhdTimescale = binary.BigEndian.Uint32(payload[20:24])
		dur := binary.BigEndian.Uint64(payload[24:32])
		tr.mdhdDuration = dur
		tr.mdhdIndeterminate = dur == math.MaxUint64
		tr.hasMDHD = true
		return nil
	default:
		return fmt.Errorf("mp4 unsupported mdhd version %d", ver)
	}
}

func parseMP4Minf(data []byte, tr *mp4TrackInfo) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		if boxType == "stbl" {
			return parseMP4Stbl(payload, tr)
		}
		return nil
	})
}

func parseMP4Stbl(data []byte, tr *mp4TrackInfo) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		switch boxType {
		case "stsd":
			if len(payload) < 8 {
				return errors.New("mp4 stsd truncated")
			}
			tr.stsdEntryCount = binary.BigEndian.Uint32(payload[4:8])
		case "stsz":
			return parseMP4STSZ(payload, tr)
		case "stz2":
			return parseMP4STZ2(payload, tr)
		case "stts":
			return parseMP4STTS(payload, tr)
		}
		return nil
	})
}

func parseMP4STSZ(payload []byte, tr *mp4TrackInfo) error {
	if len(payload) < 12 {
		return errors.New("mp4 stsz truncated")
	}
	sampleSize := binary.BigEndian.Uint32(payload[4:8])
	sampleCount := binary.BigEndian.Uint32(payload[8:12])
	tr.hasSTSZ = true
	tr.stszSampleCount = sampleCount
	if sampleSize > 0 {
		tr.stszTotalBytes = uint64(sampleSize) * uint64(sampleCount)
		return nil
	}
	needed := uint64(12) + uint64(sampleCount)*4
	if uint64(len(payload)) < needed {
		return errors.New("mp4 stsz entry table truncated")
	}
	var sum uint64
	for i := uint32(0); i < sampleCount; i++ {
		off := 12 + int(i)*4
		sz := binary.BigEndian.Uint32(payload[off : off+4])
		sum += uint64(sz)
	}
	tr.stszTotalBytes = sum
	return nil
}

func parseMP4STZ2(payload []byte, tr *mp4TrackInfo) error {
	if len(payload) < 12 {
		return errors.New("mp4 stz2 truncated")
	}
	fieldSize := payload[7]
	sampleCount := binary.BigEndian.Uint32(payload[8:12])
	if fieldSize != 4 && fieldSize != 8 && fieldSize != 16 {
		return fmt.Errorf("mp4 stz2 invalid field_size %d", fieldSize)
	}
	var neededBytes uint64
	switch fieldSize {
	case 4:
		neededBytes = (uint64(sampleCount) + 1) / 2
	case 8:
		neededBytes = uint64(sampleCount)
	case 16:
		neededBytes = uint64(sampleCount) * 2
	}
	if uint64(len(payload)-12) < neededBytes {
		return errors.New("mp4 stz2 table truncated")
	}
	var sum uint64
	for i := uint32(0); i < sampleCount; i++ {
		switch fieldSize {
		case 4:
			b := payload[12+int(i/2)]
			if i%2 == 0 {
				sum += uint64(b >> 4)
			} else {
				sum += uint64(b & 0x0F)
			}
		case 8:
			sum += uint64(payload[12+int(i)])
		case 16:
			off := 12 + int(i)*2
			sum += uint64(binary.BigEndian.Uint16(payload[off : off+2]))
		}
	}
	tr.hasSTSZ = true
	tr.stszSampleCount = sampleCount
	tr.stszTotalBytes = sum
	return nil
}

func parseMP4STTS(payload []byte, tr *mp4TrackInfo) error {
	if len(payload) < 8 {
		return errors.New("mp4 stts truncated")
	}
	entryCount := binary.BigEndian.Uint32(payload[4:8])
	if uint64(len(payload)-8) < uint64(entryCount)*8 {
		return errors.New("mp4 stts entry table truncated")
	}
	var total uint64
	for i := uint32(0); i < entryCount; i++ {
		off := 8 + int(i)*8
		count := binary.BigEndian.Uint32(payload[off : off+4])
		delta := binary.BigEndian.Uint32(payload[off+4 : off+8])
		total += uint64(count) * uint64(delta)
	}
	tr.sttsDuration = total
	return nil
}

func parseMP4Moof(data []byte, state *mp4ParseState) error {
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		if boxType == "traf" {
			return parseMP4Traf(payload, state)
		}
		return nil
	})
}

func parseMP4Traf(data []byte, state *mp4ParseState) error {
	var (
		hasTFHD          bool
		trackID          uint32
		defaultSampleDur uint32
		defaultSampleSz  uint32
	)
	return iterMP4ChildBoxes(data, func(boxType string, payload []byte) error {
		switch boxType {
		case "tfhd":
			if len(payload) < 8 {
				return errors.New("mp4 tfhd truncated")
			}
			flags := uint32(payload[1])<<16 | uint32(payload[2])<<8 | uint32(payload[3])
			trackID = binary.BigEndian.Uint32(payload[4:8])
			if def, ok := state.trexDefaults[trackID]; ok {
				defaultSampleDur = def.defaultSampleDuration
				defaultSampleSz = def.defaultSampleSize
			}
			off := 8
			if flags&0x000001 != 0 { // base-data-offset
				off += 8
			}
			if flags&0x000002 != 0 { // sample-description-index
				off += 4
			}
			if flags&0x000008 != 0 { // default-sample-duration
				if off+4 > len(payload) {
					return errors.New("mp4 tfhd default-sample-duration truncated")
				}
				defaultSampleDur = binary.BigEndian.Uint32(payload[off : off+4])
				off += 4
			}
			if flags&0x000010 != 0 { // default-sample-size
				if off+4 > len(payload) {
					return errors.New("mp4 tfhd default-sample-size truncated")
				}
				defaultSampleSz = binary.BigEndian.Uint32(payload[off : off+4])
			}
			hasTFHD = true

		case "trun":
			if !hasTFHD {
				return errors.New("mp4 trun encountered before tfhd")
			}
			if len(payload) < 8 {
				return errors.New("mp4 trun truncated")
			}
			flags := uint32(payload[1])<<16 | uint32(payload[2])<<8 | uint32(payload[3])
			sampleCount := binary.BigEndian.Uint32(payload[4:8])
			off := 8
			if flags&0x000001 != 0 { // data-offset
				off += 4
			}
			if flags&0x000004 != 0 { // first-sample-flags
				off += 4
			}
			hasDur := flags&0x000100 != 0
			hasSize := flags&0x000200 != 0
			hasFlags := flags&0x000400 != 0
			hasComp := flags&0x000800 != 0

			entryBytes := 0
			if hasDur {
				entryBytes += 4
			}
			if hasSize {
				entryBytes += 4
			}
			if hasFlags {
				entryBytes += 4
			}
			if hasComp {
				entryBytes += 4
			}
			if uint64(off)+uint64(sampleCount)*uint64(entryBytes) > uint64(len(payload)) {
				return errors.New("mp4 trun sample table truncated")
			}

			stats := state.moofSamples[trackID]
			if stats == nil {
				stats = &mp4FragTrackStats{}
				state.moofSamples[trackID] = stats
			}
			for i := uint32(0); i < sampleCount; i++ {
				dur := defaultSampleDur
				sz := defaultSampleSz
				if hasDur {
					dur = binary.BigEndian.Uint32(payload[off : off+4])
					off += 4
				}
				if hasSize {
					sz = binary.BigEndian.Uint32(payload[off : off+4])
					off += 4
				}
				if hasFlags {
					off += 4
				}
				if hasComp {
					off += 4
				}
				stats.sampleCount++
				stats.totalBytes += uint64(sz)
				stats.totalDuration += uint64(dur)
			}
		}
		return nil
	})
}

// --- WebM (EBML / Matroska subset) streaming container & video-track verification ---

const (
	ebmlIDEBML           uint32 = 0x1A45DFA3
	ebmlIDDocType        uint32 = 0x4282
	ebmlIDSegment        uint32 = 0x18538067
	ebmlIDSeekHead       uint32 = 0x114D9B74
	ebmlIDInfo           uint32 = 0x1549A966
	ebmlIDTimestampScale uint32 = 0x2AD7B1
	ebmlIDDuration       uint32 = 0x4489
	ebmlIDTracks         uint32 = 0x1654AE6B
	ebmlIDTrackEntry     uint32 = 0xAE
	ebmlIDTrackNumber    uint32 = 0xD7
	ebmlIDTrackType      uint32 = 0x83
	ebmlIDVideo          uint32 = 0xE0
	ebmlIDPixelWidth     uint32 = 0xB0
	ebmlIDPixelHeight    uint32 = 0xBA
	ebmlIDCluster        uint32 = 0x1F43B675
	ebmlIDSimpleBlock    uint32 = 0xA3
	ebmlIDBlockGroup     uint32 = 0xA0
	ebmlIDBlock          uint32 = 0xA1
	ebmlIDCues           uint32 = 0x1C53BB6B
	ebmlIDTags           uint32 = 0x1254C367
	ebmlIDAttachments    uint32 = 0x1941A469
	ebmlIDChapters       uint32 = 0x1043A770
	ebmlIDVoid           uint32 = 0xEC
	ebmlIDCRC32          uint32 = 0xBF
)

type ebmlElemHeader struct {
	id         uint32
	size       uint64
	unknown    bool
	headerSize int64
}

type ebmlStreamReader struct {
	r       io.Reader
	hasPeek bool
	peek    ebmlElemHeader
}

func (e *ebmlStreamReader) nextHeader() (ebmlElemHeader, error) {
	if e.hasPeek {
		e.hasPeek = false
		return e.peek, nil
	}
	id, idLen, err := readEBMLID(e.r)
	if err != nil {
		return ebmlElemHeader{}, err
	}
	size, unknown, sizeLen, err := readEBMLSize(e.r)
	if err != nil {
		return ebmlElemHeader{}, err
	}
	return ebmlElemHeader{
		id:         id,
		size:       size,
		unknown:    unknown,
		headerSize: int64(idLen + sizeLen),
	}, nil
}

func (e *ebmlStreamReader) unreadHeader(h ebmlElemHeader) {
	e.peek = h
	e.hasPeek = true
}

func verifyWebMVideoStream(r io.Reader) error {
	er := &ebmlStreamReader{r: r}

	// 1. First element MUST be EBML header with DocType == "webm".
	ebmlHdr, err := er.nextHeader()
	if err != nil {
		return fmt.Errorf("webm read EBML header: %w", err)
	}
	if ebmlHdr.id != ebmlIDEBML || ebmlHdr.unknown || ebmlHdr.size == 0 || ebmlHdr.size > 64*1024 {
		return errors.New("webm missing valid EBML header")
	}
	ebmlPayload := make([]byte, ebmlHdr.size)
	if _, err := io.ReadFull(r, ebmlPayload); err != nil {
		return fmt.Errorf("webm truncated EBML header: %w", err)
	}
	docType, err := parseEBMLDocType(ebmlPayload)
	if err != nil {
		return err
	}
	if docType != "webm" {
		return fmt.Errorf("ebml DocType %q is not webm", docType)
	}

	// 2. Locate Segment element (skipping optional Void/CRC-32).
	var segHdr ebmlElemHeader
	for {
		hdr, err := er.nextHeader()
		if err != nil {
			return fmt.Errorf("webm missing Segment element: %w", err)
		}
		if hdr.id == ebmlIDVoid || hdr.id == ebmlIDCRC32 {
			if hdr.unknown {
				return errors.New("webm void/crc element cannot have unknown size")
			}
			if _, err := io.CopyN(io.Discard, r, int64(hdr.size)); err != nil {
				return fmt.Errorf("webm truncated header padding: %w", err)
			}
			continue
		}
		if hdr.id != ebmlIDSegment {
			return fmt.Errorf("webm expected Segment element, got 0x%X", hdr.id)
		}
		segHdr = hdr
		break
	}

	type webmVideoTrack struct {
		width  uint64
		height uint64
	}
	videoTracks := make(map[uint64]webmVideoTrack)
	blocksByTrack := make(map[uint64]uint64)
	sawDuration := false
	durationVal := 0.0
	timestampScale := uint64(1000000)

	segRemaining := int64(-1)
	if !segHdr.unknown {
		if segHdr.size > math.MaxInt64 {
			return errors.New("webm Segment size overflow")
		}
		segRemaining = int64(segHdr.size)
	}

	for {
		if segRemaining == 0 {
			break
		}
		hdr, err := er.nextHeader()
		if errors.Is(err, io.EOF) {
			if segRemaining > 0 {
				return errors.New("webm truncated Segment")
			}
			break
		}
		if err != nil {
			return fmt.Errorf("webm segment element: %w", err)
		}
		if segRemaining >= 0 {
			if hdr.headerSize > segRemaining {
				return errors.New("webm element overflows Segment bounds")
			}
			segRemaining -= hdr.headerSize
		}

		// A new top-level EBML/Segment ends an unknown-size Segment.
		if segRemaining < 0 && (hdr.id == ebmlIDEBML || hdr.id == ebmlIDSegment) {
			return errors.New("webm unexpected concatenated top-level EBML element")
		}

		if !hdr.unknown && segRemaining >= 0 {
			if hdr.size > uint64(segRemaining) {
				return fmt.Errorf("webm element 0x%X exceeds Segment bounds", hdr.id)
			}
		}

		switch hdr.id {
		case ebmlIDInfo:
			if hdr.unknown || hdr.size > maxEBMLMetaBytes {
				return errors.New("webm Info element has invalid size")
			}
			buf := make([]byte, hdr.size)
			if _, err := io.ReadFull(r, buf); err != nil {
				return fmt.Errorf("webm truncated Info element: %w", err)
			}
			if segRemaining >= 0 {
				segRemaining -= int64(hdr.size)
			}
			if err := parseWebMInfo(buf, &timestampScale, &sawDuration, &durationVal); err != nil {
				return err
			}

		case ebmlIDTracks:
			if hdr.unknown || hdr.size > maxEBMLMetaBytes {
				return errors.New("webm Tracks element has invalid size")
			}
			buf := make([]byte, hdr.size)
			if _, err := io.ReadFull(r, buf); err != nil {
				return fmt.Errorf("webm truncated Tracks element: %w", err)
			}
			if segRemaining >= 0 {
				segRemaining -= int64(hdr.size)
			}
			if err := parseWebMTracks(buf, func(trackNum, width, height uint64) {
				videoTracks[trackNum] = webmVideoTrack{width: width, height: height}
			}); err != nil {
				return err
			}

		case ebmlIDCluster:
			consumed, err := parseWebMCluster(er, hdr, segRemaining, blocksByTrack)
			if err != nil {
				return err
			}
			if segRemaining >= 0 {
				segRemaining -= consumed
			}

		default:
			if hdr.unknown {
				return fmt.Errorf("webm element 0x%X cannot have unknown size", hdr.id)
			}
			if hdr.size > math.MaxInt64 {
				return errors.New("webm element size overflow")
			}
			if _, err := io.CopyN(io.Discard, r, int64(hdr.size)); err != nil {
				return fmt.Errorf("webm truncated element 0x%X: %w", hdr.id, err)
			}
			if segRemaining >= 0 {
				segRemaining -= int64(hdr.size)
			}
		}
	}

	// Ensure no trailing corrupt bytes exist after a bounded Segment.
	if segRemaining == 0 {
		var extra [1]byte
		if n, err := r.Read(extra[:]); n > 0 || (err != nil && !errors.Is(err, io.EOF)) {
			return errors.New("webm unexpected trailing bytes after Segment")
		}
	}

	if timestampScale == 0 {
		return errors.New("webm TimestampScale must be positive")
	}
	if sawDuration && (math.IsNaN(durationVal) || math.IsInf(durationVal, 0) || durationVal <= 0) {
		return errors.New("webm Duration must be finite and positive")
	}
	if len(videoTracks) == 0 {
		return errors.New("webm contains no video track (TrackType=1 with non-zero PixelWidth/PixelHeight)")
	}

	hasVideoBlocks := false
	for trackNum := range videoTracks {
		if blocksByTrack[trackNum] > 0 {
			hasVideoBlocks = true
			break
		}
	}
	if !hasVideoBlocks {
		return errors.New("webm contains no video frame blocks in Cluster")
	}
	return nil
}

func parseWebMCluster(
	er *ebmlStreamReader,
	clusterHdr ebmlElemHeader,
	segRemaining int64,
	blocksByTrack map[uint64]uint64,
) (int64, error) {
	if !clusterHdr.unknown && clusterHdr.size > math.MaxInt64 {
		return 0, errors.New("webm Cluster size overflow")
	}
	clusterRem := int64(-1)
	if !clusterHdr.unknown {
		clusterRem = int64(clusterHdr.size)
	}
	var totalConsumed int64

	for {
		if clusterRem == 0 {
			return totalConsumed, nil
		}
		if segRemaining >= 0 && totalConsumed == segRemaining {
			if clusterRem > 0 {
				return totalConsumed, errors.New("webm truncated Cluster")
			}
			return totalConsumed, nil
		}

		hdr, err := er.nextHeader()
		if errors.Is(err, io.EOF) {
			if clusterRem > 0 {
				return totalConsumed, errors.New("webm truncated Cluster")
			}
			return totalConsumed, nil
		}
		if err != nil {
			return totalConsumed, fmt.Errorf("webm cluster child header: %w", err)
		}

		// Unknown-size Cluster terminates when the next Segment-level/top-level element appears.
		if clusterRem < 0 && isWebMSegmentLevelID(hdr.id) {
			er.unreadHeader(hdr)
			return totalConsumed, nil
		}

		if clusterRem >= 0 {
			if hdr.headerSize > clusterRem {
				return totalConsumed, errors.New("webm cluster child header overflows Cluster")
			}
			clusterRem -= hdr.headerSize
		}
		totalConsumed += hdr.headerSize
		if segRemaining >= 0 && totalConsumed > segRemaining {
			return totalConsumed, errors.New("webm cluster overflows Segment")
		}

		if hdr.unknown {
			return totalConsumed, fmt.Errorf("webm cluster child 0x%X cannot have unknown size", hdr.id)
		}
		if hdr.size > math.MaxInt64 {
			return totalConsumed, errors.New("webm cluster child size overflow")
		}
		childSize := int64(hdr.size)
		if clusterRem >= 0 && childSize > clusterRem {
			return totalConsumed, fmt.Errorf("webm cluster child 0x%X exceeds Cluster bounds", hdr.id)
		}
		if segRemaining >= 0 && totalConsumed+childSize > segRemaining {
			return totalConsumed, fmt.Errorf("webm cluster child 0x%X exceeds Segment bounds", hdr.id)
		}

		switch hdr.id {
		case ebmlIDSimpleBlock:
			trackNum, err := verifyWebMBlockPayload(er.r, childSize)
			if err != nil {
				return totalConsumed, fmt.Errorf("webm SimpleBlock: %w", err)
			}
			blocksByTrack[trackNum]++

		case ebmlIDBlockGroup:
			if err := parseWebMBlockGroup(er.r, childSize, blocksByTrack); err != nil {
				return totalConsumed, err
			}

		default:
			if _, err := io.CopyN(io.Discard, er.r, childSize); err != nil {
				return totalConsumed, fmt.Errorf("webm truncated cluster child 0x%X: %w", hdr.id, err)
			}
		}

		if clusterRem >= 0 {
			clusterRem -= childSize
		}
		totalConsumed += childSize
	}
}

func parseWebMBlockGroup(r io.Reader, groupSize int64, blocksByTrack map[uint64]uint64) error {
	rem := groupSize
	for rem > 0 {
		id, idLen, err := readEBMLID(r)
		if err != nil {
			return fmt.Errorf("webm BlockGroup child id: %w", err)
		}
		size, unknown, sizeLen, err := readEBMLSize(r)
		if err != nil {
			return fmt.Errorf("webm BlockGroup child size: %w", err)
		}
		hdrLen := int64(idLen + sizeLen)
		if unknown || hdrLen > rem || size > uint64(rem-hdrLen) {
			return errors.New("webm BlockGroup child exceeds bounds")
		}
		rem -= hdrLen
		childSize := int64(size)
		if id == ebmlIDBlock {
			trackNum, err := verifyWebMBlockPayload(r, childSize)
			if err != nil {
				return fmt.Errorf("webm Block: %w", err)
			}
			blocksByTrack[trackNum]++
		} else {
			if _, err := io.CopyN(io.Discard, r, childSize); err != nil {
				return fmt.Errorf("webm BlockGroup child 0x%X truncated: %w", id, err)
			}
		}
		rem -= childSize
	}
	return nil
}

func verifyWebMBlockPayload(r io.Reader, blockSize int64) (uint64, error) {
	if blockSize < 5 {
		return 0, fmt.Errorf("block too short (%d bytes)", blockSize)
	}
	trackNum, unknown, vintLen, err := readEBMLSize(r)
	if err != nil {
		return 0, fmt.Errorf("read track number: %w", err)
	}
	if unknown || trackNum == 0 {
		return 0, errors.New("invalid block track number")
	}
	if int64(vintLen)+3 >= blockSize {
		return 0, errors.New("block has empty frame payload")
	}
	var hdrRest [3]byte // int16 timecode + 1-byte flags
	if _, err := io.ReadFull(r, hdrRest[:]); err != nil {
		return 0, fmt.Errorf("read block flags: %w", err)
	}
	frameBytes := blockSize - int64(vintLen) - 3
	if _, err := io.CopyN(io.Discard, r, frameBytes); err != nil {
		return 0, fmt.Errorf("truncated block frame data: %w", err)
	}
	return trackNum, nil
}

func isWebMSegmentLevelID(id uint32) bool {
	switch id {
	case ebmlIDCluster,
		ebmlIDCues,
		ebmlIDTracks,
		ebmlIDInfo,
		ebmlIDTags,
		ebmlIDSeekHead,
		ebmlIDAttachments,
		ebmlIDChapters,
		ebmlIDSegment,
		ebmlIDEBML:
		return true
	default:
		return false
	}
}

func iterEBMLChildren(data []byte, fn func(id uint32, payload []byte) error) error {
	r := bytes.NewReader(data)
	for r.Len() > 0 {
		id, _, err := readEBMLID(r)
		if err != nil {
			return fmt.Errorf("ebml child id: %w", err)
		}
		size, unknown, _, err := readEBMLSize(r)
		if err != nil {
			return fmt.Errorf("ebml child size: %w", err)
		}
		if unknown || size > uint64(r.Len()) {
			return fmt.Errorf("ebml child 0x%X overflows parent", id)
		}
		payload := make([]byte, size)
		if _, err := io.ReadFull(r, payload); err != nil {
			return fmt.Errorf("ebml child 0x%X truncated: %w", id, err)
		}
		if err := fn(id, payload); err != nil {
			return err
		}
	}
	return nil
}

func parseEBMLDocType(data []byte) (string, error) {
	var docType string
	err := iterEBMLChildren(data, func(id uint32, payload []byte) error {
		if id == ebmlIDDocType {
			docType = strings.TrimRight(string(payload), "\x00")
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return docType, nil
}

func parseWebMInfo(data []byte, timestampScale *uint64, sawDuration *bool, durationVal *float64) error {
	return iterEBMLChildren(data, func(id uint32, payload []byte) error {
		switch id {
		case ebmlIDTimestampScale:
			v, err := parseEBMLUint(payload)
			if err != nil {
				return fmt.Errorf("webm TimestampScale: %w", err)
			}
			*timestampScale = v
		case ebmlIDDuration:
			v, err := parseEBMLFloat(payload)
			if err != nil {
				return fmt.Errorf("webm Duration: %w", err)
			}
			*sawDuration = true
			*durationVal = v
		}
		return nil
	})
}

func parseWebMTracks(data []byte, onVideoTrack func(trackNum, width, height uint64)) error {
	return iterEBMLChildren(data, func(id uint32, payload []byte) error {
		if id != ebmlIDTrackEntry {
			return nil
		}
		var (
			trackNum  uint64
			trackType uint64
			width     uint64
			height    uint64
		)
		err := iterEBMLChildren(payload, func(tid uint32, tp []byte) error {
			switch tid {
			case ebmlIDTrackNumber:
				v, err := parseEBMLUint(tp)
				if err != nil {
					return fmt.Errorf("webm TrackNumber: %w", err)
				}
				trackNum = v
			case ebmlIDTrackType:
				v, err := parseEBMLUint(tp)
				if err != nil {
					return fmt.Errorf("webm TrackType: %w", err)
				}
				trackType = v
			case ebmlIDVideo:
				return iterEBMLChildren(tp, func(vid uint32, vp []byte) error {
					switch vid {
					case ebmlIDPixelWidth:
						v, err := parseEBMLUint(vp)
						if err != nil {
							return fmt.Errorf("webm PixelWidth: %w", err)
						}
						width = v
					case ebmlIDPixelHeight:
						v, err := parseEBMLUint(vp)
						if err != nil {
							return fmt.Errorf("webm PixelHeight: %w", err)
						}
						height = v
					}
					return nil
				})
			}
			return nil
		})
		if err != nil {
			return err
		}
		// TrackType == 1 is video per Matroska/WebM specification.
		if trackType == 1 && trackNum > 0 && width > 0 && height > 0 {
			onVideoTrack(trackNum, width, height)
		}
		return nil
	})
}

func readEBMLID(r io.Reader) (uint32, int, error) {
	var first [1]byte
	if _, err := io.ReadFull(r, first[:]); err != nil {
		return 0, 0, err
	}
	lz := bits.LeadingZeros8(first[0])
	if lz > 3 {
		return 0, 0, errors.New("invalid EBML element ID VINT")
	}
	length := lz + 1
	id := uint32(first[0])
	if length > 1 {
		var rest [3]byte
		if _, err := io.ReadFull(r, rest[:length-1]); err != nil {
			return 0, 0, io.ErrUnexpectedEOF
		}
		for i := 0; i < length-1; i++ {
			id = (id << 8) | uint32(rest[i])
		}
	}
	return id, length, nil
}

func readEBMLSize(r io.Reader) (uint64, bool, int, error) {
	var first [1]byte
	if _, err := io.ReadFull(r, first[:]); err != nil {
		return 0, false, 0, io.ErrUnexpectedEOF
	}
	lz := bits.LeadingZeros8(first[0])
	if lz > 7 {
		return 0, false, 0, errors.New("invalid EBML size VINT")
	}
	length := lz + 1
	mask := byte(0xFF >> uint(length))
	val := uint64(first[0] & mask)
	allOnes := uint64(mask)
	if length > 1 {
		var rest [7]byte
		if _, err := io.ReadFull(r, rest[:length-1]); err != nil {
			return 0, false, 0, io.ErrUnexpectedEOF
		}
		for i := 0; i < length-1; i++ {
			val = (val << 8) | uint64(rest[i])
			allOnes = (allOnes << 8) | 0xFF
		}
	}
	return val, val == allOnes, length, nil
}

func parseEBMLUint(data []byte) (uint64, error) {
	if len(data) > 8 {
		return 0, fmt.Errorf("uint exceeds 8 bytes (%d)", len(data))
	}
	var out uint64
	for _, b := range data {
		out = (out << 8) | uint64(b)
	}
	return out, nil
}

func parseEBMLFloat(data []byte) (float64, error) {
	switch len(data) {
	case 0:
		return 0, nil
	case 4:
		return float64(math.Float32frombits(binary.BigEndian.Uint32(data))), nil
	case 8:
		return math.Float64frombits(binary.BigEndian.Uint64(data)), nil
	default:
		return 0, fmt.Errorf("invalid EBML float length %d", len(data))
	}
}
