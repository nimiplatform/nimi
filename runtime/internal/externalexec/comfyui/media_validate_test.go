package comfyui

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

// --- Synthetic valid & invalid container builders for deterministic unit tests ---

func mp4Box(boxType string, payload []byte) []byte {
	out := make([]byte, 8+len(payload))
	binary.BigEndian.PutUint32(out[0:4], uint32(len(out)))
	copy(out[4:8], boxType)
	copy(out[8:], payload)
	return out
}

func mp4FullBox(boxType string, version byte, flags uint32, body []byte) []byte {
	payload := make([]byte, 4+len(body))
	payload[0] = version
	payload[1] = byte(flags >> 16)
	payload[2] = byte(flags >> 8)
	payload[3] = byte(flags)
	copy(payload[4:], body)
	return mp4Box(boxType, payload)
}

func mp4MVHDv0(timescale, duration uint32) []byte {
	// ISO/IEC 14496-12 mvhd v0 body after version+flags = 96 bytes (total payload 100).
	body := make([]byte, 96)
	binary.BigEndian.PutUint32(body[8:12], timescale)
	binary.BigEndian.PutUint32(body[12:16], duration)
	binary.BigEndian.PutUint32(body[16:20], 0x00010000) // rate 1.0
	binary.BigEndian.PutUint16(body[20:22], 0x0100)     // volume 1.0
	binary.BigEndian.PutUint32(body[92:96], 2)          // next_track_ID
	return mp4FullBox("mvhd", 0, 0, body)
}

func mp4TKHDv0(trackID, duration, widthPx, heightPx uint32) []byte {
	// ISO/IEC 14496-12 tkhd v0 body after version+flags = 80 bytes (total payload 84).
	body := make([]byte, 80)
	binary.BigEndian.PutUint32(body[8:12], trackID)
	binary.BigEndian.PutUint32(body[16:20], duration)
	binary.BigEndian.PutUint32(body[72:76], widthPx<<16)
	binary.BigEndian.PutUint32(body[76:80], heightPx<<16)
	return mp4FullBox("tkhd", 0, 0x000003, body)
}

func mp4MDHDv0(timescale, duration uint32) []byte {
	// ISO/IEC 14496-12 mdhd v0 body after version+flags = 20 bytes (total payload 24).
	body := make([]byte, 20)
	binary.BigEndian.PutUint32(body[8:12], timescale)
	binary.BigEndian.PutUint32(body[12:16], duration)
	return mp4FullBox("mdhd", 0, 0, body)
}

func mp4HDLR(handlerType string) []byte {
	body := make([]byte, 21)
	copy(body[4:8], handlerType)
	return mp4FullBox("hdlr", 0, 0, body)
}

func mp4STSD(entryFourCC string) []byte {
	entry := mp4Box(entryFourCC, make([]byte, 16))
	body := make([]byte, 4+len(entry))
	binary.BigEndian.PutUint32(body[0:4], 1)
	copy(body[4:], entry)
	return mp4FullBox("stsd", 0, 0, body)
}

func mp4STSZ(sampleSizes []uint32) []byte {
	body := make([]byte, 8+len(sampleSizes)*4)
	binary.BigEndian.PutUint32(body[0:4], 0) // variable sizes
	binary.BigEndian.PutUint32(body[4:8], uint32(len(sampleSizes)))
	for i, sz := range sampleSizes {
		binary.BigEndian.PutUint32(body[8+i*4:12+i*4], sz)
	}
	return mp4FullBox("stsz", 0, 0, body)
}

func mp4STTS(count, delta uint32) []byte {
	body := make([]byte, 12)
	binary.BigEndian.PutUint32(body[0:4], 1)
	binary.BigEndian.PutUint32(body[4:8], count)
	binary.BigEndian.PutUint32(body[8:12], delta)
	return mp4FullBox("stts", 0, 0, body)
}

type testMP4Options struct {
	handlerType   string
	widthPx       uint32
	heightPx      uint32
	mvhdTimescale uint32
	mvhdDuration  uint32
	mdhdDuration  uint32
	sampleSizes   []uint32
	mdatLen       int
	omitMdat      bool
	fragmented    bool
}

func buildTestMP4(opts testMP4Options) []byte {
	var out bytes.Buffer
	ftypPayload := []byte("isom\x00\x00\x02\x00isomiso2mp41")
	out.Write(mp4Box("ftyp", ftypPayload))

	entryCC := "avc1"
	if opts.handlerType == "soun" {
		entryCC = "mp4a"
	}

	var stbl bytes.Buffer
	stbl.Write(mp4STSD(entryCC))
	if opts.fragmented {
		stbl.Write(mp4STSZ(nil))
	} else {
		stbl.Write(mp4STSZ(opts.sampleSizes))
		if len(opts.sampleSizes) > 0 {
			stbl.Write(mp4STTS(uint32(len(opts.sampleSizes)), 33))
		}
	}
	minf := mp4Box("minf", mp4Box("stbl", stbl.Bytes()))

	var mdia bytes.Buffer
	mdia.Write(mp4MDHDv0(1000, opts.mdhdDuration))
	mdia.Write(mp4HDLR(opts.handlerType))
	mdia.Write(minf)

	var trak bytes.Buffer
	trak.Write(mp4TKHDv0(1, opts.mvhdDuration, opts.widthPx, opts.heightPx))
	trak.Write(mp4Box("mdia", mdia.Bytes()))

	var moov bytes.Buffer
	moov.Write(mp4MVHDv0(opts.mvhdTimescale, opts.mvhdDuration))
	moov.Write(mp4Box("trak", trak.Bytes()))

	if opts.fragmented {
		// mvex with mehd + trex
		mehdBody := make([]byte, 4)
		binary.BigEndian.PutUint32(mehdBody, 1000)
		trexBody := make([]byte, 20)
		binary.BigEndian.PutUint32(trexBody[0:4], 1)    // track_ID
		binary.BigEndian.PutUint32(trexBody[4:8], 1)    // default_sample_description_index
		binary.BigEndian.PutUint32(trexBody[8:12], 33)  // default_sample_duration
		binary.BigEndian.PutUint32(trexBody[12:16], 16) // default_sample_size
		var mvex bytes.Buffer
		mvex.Write(mp4FullBox("mehd", 0, 0, mehdBody))
		mvex.Write(mp4FullBox("trex", 0, 0, trexBody))
		moov.Write(mp4Box("mvex", mvex.Bytes()))
	}

	out.Write(mp4Box("moov", moov.Bytes()))

	if opts.fragmented {
		tfhdBody := make([]byte, 4)
		binary.BigEndian.PutUint32(tfhdBody[0:4], 1) // track_ID
		trunBody := make([]byte, 4)
		binary.BigEndian.PutUint32(trunBody[0:4], 2) // 2 samples using trex defaults (2 * 16 = 32 bytes)
		var traf bytes.Buffer
		traf.Write(mp4FullBox("tfhd", 0, 0, tfhdBody))
		traf.Write(mp4FullBox("trun", 0, 0, trunBody))
		out.Write(mp4Box("moof", mp4Box("traf", traf.Bytes())))
	}

	if !opts.omitMdat {
		mdatPayload := bytes.Repeat([]byte{0xAB}, opts.mdatLen)
		out.Write(mp4Box("mdat", mdatPayload))
	}
	return out.Bytes()
}

func validMP4VideoBytes() []byte {
	return buildTestMP4(testMP4Options{
		handlerType:   "vide",
		widthPx:       320,
		heightPx:      240,
		mvhdTimescale: 1000,
		mvhdDuration:  1000,
		mdhdDuration:  1000,
		sampleSizes:   []uint32{24, 24, 24},
		mdatLen:       72,
	})
}

func audioOnlyMP4Bytes() []byte {
	return buildTestMP4(testMP4Options{
		handlerType:   "soun",
		widthPx:       0,
		heightPx:      0,
		mvhdTimescale: 44100,
		mvhdDuration:  44100,
		mdhdDuration:  44100,
		sampleSizes:   []uint32{32, 32},
		mdatLen:       64,
	})
}

// --- WebM / EBML builder ---

func ebmlIDBytes(id uint32) []byte {
	switch {
	case id <= 0xFF:
		return []byte{byte(id)}
	case id <= 0xFFFF:
		return []byte{byte(id >> 8), byte(id)}
	case id <= 0xFFFFFF:
		return []byte{byte(id >> 16), byte(id >> 8), byte(id)}
	default:
		return []byte{byte(id >> 24), byte(id >> 16), byte(id >> 8), byte(id)}
	}
}

func ebmlSizeVint(n uint64) []byte {
	switch {
	case n < 0x7F:
		return []byte{byte(0x80 | n)}
	case n < 0x3FFF:
		return []byte{byte(0x40 | (n >> 8)), byte(n)}
	case n < 0x1FFFFF:
		return []byte{byte(0x20 | (n >> 16)), byte(n >> 8), byte(n)}
	default:
		return []byte{byte(0x10 | (n >> 24)), byte(n >> 16), byte(n >> 8), byte(n)}
	}
}

func ebmlElem(id uint32, payload []byte) []byte {
	var b bytes.Buffer
	b.Write(ebmlIDBytes(id))
	b.Write(ebmlSizeVint(uint64(len(payload))))
	b.Write(payload)
	return b.Bytes()
}

func ebmlUintElem(id uint32, val uint64) []byte {
	if val == 0 {
		return ebmlElem(id, []byte{0})
	}
	var raw [8]byte
	binary.BigEndian.PutUint64(raw[:], val)
	start := 0
	for start < 7 && raw[start] == 0 {
		start++
	}
	return ebmlElem(id, raw[start:])
}

func ebmlFloat64Elem(id uint32, val float64) []byte {
	var raw [8]byte
	binary.BigEndian.PutUint64(raw[:], math.Float64bits(val))
	return ebmlElem(id, raw[:])
}

type testWebMOptions struct {
	docType              string
	trackNumber          uint64
	trackType            uint64 // 1 = video, 2 = audio
	pixelWidth           uint64
	pixelHeight          uint64
	duration             *float64
	blockTrackNum        uint64
	omitCluster          bool
	useBlockGroup        bool
	unknownSizeStreaming bool
}

func buildTestWebM(opts testWebMOptions) []byte {
	docType := opts.docType
	if docType == "" {
		docType = "webm"
	}
	ebmlHeader := ebmlElem(ebmlIDEBML, ebmlElem(ebmlIDDocType, []byte(docType)))

	var info bytes.Buffer
	info.Write(ebmlUintElem(ebmlIDTimestampScale, 1000000))
	if opts.duration != nil {
		info.Write(ebmlFloat64Elem(ebmlIDDuration, *opts.duration))
	}

	var trackEntry bytes.Buffer
	trackEntry.Write(ebmlUintElem(ebmlIDTrackNumber, opts.trackNumber))
	trackEntry.Write(ebmlUintElem(ebmlIDTrackType, opts.trackType))
	if opts.trackType == 1 && (opts.pixelWidth > 0 || opts.pixelHeight > 0) {
		var video bytes.Buffer
		video.Write(ebmlUintElem(ebmlIDPixelWidth, opts.pixelWidth))
		video.Write(ebmlUintElem(ebmlIDPixelHeight, opts.pixelHeight))
		trackEntry.Write(ebmlElem(ebmlIDVideo, video.Bytes()))
	}
	tracks := ebmlElem(ebmlIDTracks, ebmlElem(ebmlIDTrackEntry, trackEntry.Bytes()))

	var segBody bytes.Buffer
	segBody.Write(ebmlElem(ebmlIDInfo, info.Bytes()))
	segBody.Write(tracks)

	if !opts.omitCluster {
		var blockData bytes.Buffer
		blockData.Write(ebmlSizeVint(opts.blockTrackNum)) // track VINT
		blockData.Write([]byte{0x00, 0x00, 0x80})         // timecode=0, keyframe flag
		blockData.Write([]byte{0xDE, 0xAD, 0xBE, 0xEF})   // frame bytes

		var clusterBody bytes.Buffer
		clusterBody.Write(ebmlUintElem(0xE7, 0)) // Timestamp = 0
		if opts.useBlockGroup {
			clusterBody.Write(ebmlElem(ebmlIDBlockGroup, ebmlElem(ebmlIDBlock, blockData.Bytes())))
		} else {
			clusterBody.Write(ebmlElem(ebmlIDSimpleBlock, blockData.Bytes()))
		}
		if opts.unknownSizeStreaming {
			segBody.Write(ebmlIDBytes(ebmlIDCluster))
			segBody.Write([]byte{0xFF}) // unknown-size VINT
			segBody.Write(clusterBody.Bytes())
		} else {
			segBody.Write(ebmlElem(ebmlIDCluster, clusterBody.Bytes()))
		}
	}

	var out bytes.Buffer
	out.Write(ebmlHeader)
	if opts.unknownSizeStreaming {
		out.Write(ebmlIDBytes(ebmlIDSegment))
		out.Write([]byte{0xFF}) // unknown-size Segment
		out.Write(segBody.Bytes())
	} else {
		out.Write(ebmlElem(ebmlIDSegment, segBody.Bytes()))
	}
	return out.Bytes()
}

func validWebMVideoBytes() []byte {
	dur := 1500.0
	return buildTestWebM(testWebMOptions{
		docType:       "webm",
		trackNumber:   1,
		trackType:     1,
		pixelWidth:    320,
		pixelHeight:   240,
		duration:      &dur,
		blockTrackNum: 1,
	})
}

func audioOnlyWebMBytes() []byte {
	dur := 1500.0
	return buildTestWebM(testWebMOptions{
		docType:       "webm",
		trackNumber:   1,
		trackType:     2, // audio only!
		duration:      &dur,
		blockTrackNum: 1,
	})
}

// --- Animated GIF & Animated WebP builders ---

func buildTestGIF(frameCount int) []byte {
	palette := color.Palette{color.Black, color.White, color.RGBA{R: 255, A: 255}}
	g := &gif.GIF{
		Image: make([]*image.Paletted, frameCount),
		Delay: make([]int, frameCount),
	}
	for i := 0; i < frameCount; i++ {
		img := image.NewPaletted(image.Rect(0, 0, 2, 2), palette)
		img.SetColorIndex(0, 0, uint8(i%len(palette)))
		g.Image[i] = img
		g.Delay[i] = 10
	}
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, g); err != nil {
		panic(err)
	}
	return buf.Bytes()
}

func buildTestAnimatedWebP(t *testing.T, frameCount int, corruptFrame bool) []byte {
	t.Helper()
	// Extract genuine 2x2 VP8 frame chunk from valid static WebP fixture.
	staticWebP, err := base64.StdEncoding.DecodeString("UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoCAAIAAUAmJQBOl0AAjNAA/vmo78WxSG5nxC72MKAAAA==")
	if err != nil {
		t.Fatal(err)
	}
	// Static WebP layout: 12-byte RIFF/WEBP header + VP8 chunk (4CC + size + payload).
	vp8Chunk := staticWebP[12:]
	if string(vp8Chunk[:4]) != "VP8 " {
		t.Fatalf("unexpected webp fixture chunk %q", string(vp8Chunk[:4]))
	}
	if corruptFrame {
		corruptPayload := []byte{0x00, 0x11, 0x22, 0x33}
		vp8Chunk = make([]byte, 8+len(corruptPayload))
		copy(vp8Chunk[0:4], "VP8 ")
		binary.LittleEndian.PutUint32(vp8Chunk[4:8], uint32(len(corruptPayload)))
		copy(vp8Chunk[8:], corruptPayload)
	}

	writeChunk := func(dst *bytes.Buffer, fourCC string, payload []byte) {
		dst.WriteString(fourCC)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
		dst.Write(sz[:])
		dst.Write(payload)
		if len(payload)%2 == 1 {
			dst.WriteByte(0)
		}
	}

	var body bytes.Buffer
	body.WriteString("WEBP")

	// VP8X (10 bytes): flags=0x02 (Animation), canvas 2x2 (minus 1 = 1x1).
	vp8x := []byte{0x02, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00}
	writeChunk(&body, "VP8X", vp8x)

	// ANIM (6 bytes): bg color + loop count 0.
	writeChunk(&body, "ANIM", []byte{0x00, 0x00, 0x00, 0x00, 0x00, 0x00})

	for i := 0; i < frameCount; i++ {
		var anmf bytes.Buffer
		// 16-byte ANMF header: X=0, Y=0, W-1=1 (2px), H-1=1 (2px), Duration=100ms, Flags=0.
		anmf.Write([]byte{
			0x00, 0x00, 0x00, // X
			0x00, 0x00, 0x00, // Y
			0x01, 0x00, 0x00, // W-1 = 1
			0x01, 0x00, 0x00, // H-1 = 1
			0x64, 0x00, 0x00, // Duration = 100ms
			0x00, // Flags
		})
		anmf.Write(vp8Chunk)
		writeChunk(&body, "ANMF", anmf.Bytes())
	}

	var riff bytes.Buffer
	riff.WriteString("RIFF")
	var riffSize [4]byte
	binary.LittleEndian.PutUint32(riffSize[:], uint32(body.Len()))
	riff.Write(riffSize[:])
	riff.Write(body.Bytes())
	return riff.Bytes()
}

func TestValidateAndStreamMediaArtifact_VideoPositiveAndNegativeMatrix(t *testing.T) {
	validMP4 := validMP4VideoBytes()
	validFragMP4 := buildTestMP4(testMP4Options{
		handlerType:   "vide",
		widthPx:       128,
		heightPx:      128,
		mvhdTimescale: 1000,
		mvhdDuration:  0,
		mdhdDuration:  0,
		mdatLen:       64,
		fragmented:    true,
	})
	validWebM := validWebMVideoBytes()
	streamingWebM := buildTestWebM(testWebMOptions{
		docType:              "webm",
		trackNumber:          1,
		trackType:            1,
		pixelWidth:           160,
		pixelHeight:          90,
		blockTrackNum:        1,
		useBlockGroup:        true,
		unknownSizeStreaming: true,
	})
	animGIF := buildTestGIF(2)
	animWebP := buildTestAnimatedWebP(t, 2, false)

	passCases := []struct {
		name         string
		data         []byte
		expectedMime string
		wantMime     string
	}{
		{name: "valid_mp4_video_track", data: validMP4, expectedMime: "video/mp4", wantMime: "video/mp4"},
		{name: "valid_fragmented_mp4_video_track", data: validFragMP4, expectedMime: "video/*", wantMime: "video/mp4"},
		{name: "valid_webm_video_track", data: validWebM, expectedMime: "video/webm", wantMime: "video/webm"},
		{name: "valid_streaming_webm_blockgroup", data: streamingWebM, expectedMime: "video/*", wantMime: "video/webm"},
		{name: "valid_animated_multiframe_gif", data: animGIF, expectedMime: "image/gif", wantMime: "image/gif"},
		{name: "valid_animated_multiframe_webp", data: animWebP, expectedMime: "image/webp", wantMime: "image/webp"},
	}

	for _, tc := range passCases {
		t.Run("PASS_"+tc.name, func(t *testing.T) {
			var gotBytes []byte
			var gotMime string
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				b, err := io.ReadAll(body)
				if err != nil {
					return externalexec.CollectedArtifact{}, err
				}
				gotBytes = b
				gotMime = mime
				return externalexec.CollectedArtifact{
					ArtifactID: "art-vid-ok",
					OutputSlot: slot,
					MimeType:   mime,
					SizeBytes:  int64(len(b)),
				}, nil
			})
			art, err := ValidateAndStreamMediaArtifact(
				context.Background(),
				aicapabilities.VideoGenerate,
				bytes.NewReader(tc.data),
				int64(len(tc.data)),
				"result_video",
				tc.expectedMime,
				1024*1024,
				sink,
			)
			if err != nil {
				t.Fatalf("ValidateAndStreamMediaArtifact(%s) failed: %v", tc.name, err)
			}
			if gotMime != tc.wantMime || art.MimeType != tc.wantMime {
				t.Fatalf("mime = %q/%q, want %q", gotMime, art.MimeType, tc.wantMime)
			}
			if !bytes.Equal(gotBytes, tc.data) {
				t.Fatalf("streamed bytes mismatch for %s", tc.name)
			}
		})
	}

	zeroDur := 0.0
	nanDur := math.NaN()
	staticWebP, err := base64.StdEncoding.DecodeString("UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoCAAIAAUAmJQBOl0AAjNAA/vmo78WxSG5nxC72MKAAAA==")
	if err != nil {
		t.Fatal(err)
	}

	failCases := []struct {
		name         string
		data         []byte
		expectedMime string
		mustSkipSink bool
	}{
		{name: "audio_only_mp4", data: audioOnlyMP4Bytes(), expectedMime: "video/mp4"},
		{name: "audio_only_webm", data: audioOnlyWebMBytes(), expectedMime: "video/webm"},
		{name: "static_single_frame_gif", data: buildTestGIF(1), expectedMime: "image/gif"},
		{name: "static_png_rejected_for_video", data: testPNGPayload, expectedMime: "", mustSkipSink: true},
		{name: "static_jpeg_rejected_for_video", data: testJPEGPayload, expectedMime: "", mustSkipSink: true},
		{name: "static_single_frame_webp", data: staticWebP, expectedMime: "image/webp"},
		{name: "single_frame_animated_webp", data: buildTestAnimatedWebP(t, 1, false), expectedMime: "image/webp"},
		{name: "corrupt_animated_webp_bitstream", data: buildTestAnimatedWebP(t, 2, true), expectedMime: "image/webp"},
		{name: "truncated_mp4_mid_moov", data: validMP4[:len(validMP4)/2], expectedMime: "video/mp4"},
		{name: "truncated_mp4_mid_mdat", data: validMP4[:len(validMP4)-10], expectedMime: "video/mp4"},
		{name: "corrupt_mp4_invalid_box_size", data: append(append([]byte(nil), validMP4[:24]...), []byte{0x00, 0x00, 0x00, 0x04, 'm', 'o', 'o', 'v'}...), expectedMime: "video/mp4"},
		{name: "mp4_zero_tkhd_dimensions", data: buildTestMP4(testMP4Options{handlerType: "vide", widthPx: 0, heightPx: 240, mvhdTimescale: 1000, mvhdDuration: 1000, mdhdDuration: 1000, sampleSizes: []uint32{24}, mdatLen: 24}), expectedMime: "video/mp4"},
		{name: "mp4_zero_stsz_frames", data: buildTestMP4(testMP4Options{handlerType: "vide", widthPx: 320, heightPx: 240, mvhdTimescale: 1000, mvhdDuration: 1000, mdhdDuration: 1000, sampleSizes: nil, mdatLen: 24}), expectedMime: "video/mp4"},
		{name: "mp4_zero_mvhd_duration", data: buildTestMP4(testMP4Options{handlerType: "vide", widthPx: 320, heightPx: 240, mvhdTimescale: 1000, mvhdDuration: 0, mdhdDuration: 1000, sampleSizes: []uint32{24}, mdatLen: 24}), expectedMime: "video/mp4"},
		{name: "mp4_missing_mdat", data: buildTestMP4(testMP4Options{handlerType: "vide", widthPx: 320, heightPx: 240, mvhdTimescale: 1000, mvhdDuration: 1000, mdhdDuration: 1000, sampleSizes: []uint32{24}, omitMdat: true}), expectedMime: "video/mp4"},
		{name: "webm_zero_pixel_dims", data: buildTestWebM(testWebMOptions{docType: "webm", trackNumber: 1, trackType: 1, pixelWidth: 0, pixelHeight: 240, blockTrackNum: 1}), expectedMime: "video/webm"},
		{name: "webm_missing_cluster_blocks", data: buildTestWebM(testWebMOptions{docType: "webm", trackNumber: 1, trackType: 1, pixelWidth: 320, pixelHeight: 240, omitCluster: true}), expectedMime: "video/webm"},
		{name: "webm_cluster_only_audio_track_blocks", data: buildTestWebM(testWebMOptions{docType: "webm", trackNumber: 1, trackType: 1, pixelWidth: 320, pixelHeight: 240, blockTrackNum: 2}), expectedMime: "video/webm"},
		{name: "webm_wrong_doctype_matroska", data: buildTestWebM(testWebMOptions{docType: "matroska", trackNumber: 1, trackType: 1, pixelWidth: 320, pixelHeight: 240, blockTrackNum: 1}), expectedMime: "video/webm"},
		{name: "webm_zero_duration", data: buildTestWebM(testWebMOptions{docType: "webm", trackNumber: 1, trackType: 1, pixelWidth: 320, pixelHeight: 240, duration: &zeroDur, blockTrackNum: 1}), expectedMime: "video/webm"},
		{name: "webm_nan_duration", data: buildTestWebM(testWebMOptions{docType: "webm", trackNumber: 1, trackType: 1, pixelWidth: 320, pixelHeight: 240, duration: &nanDur, blockTrackNum: 1}), expectedMime: "video/webm"},
		{name: "truncated_webm", data: validWebM[:len(validWebM)-3], expectedMime: "video/webm"},
		{name: "truncated_animated_gif", data: animGIF[:len(animGIF)/2], expectedMime: "image/gif"},
	}

	for _, tc := range failCases {
		t.Run("FAIL_"+tc.name, func(t *testing.T) {
			sinkCalled := false
			sinkCommittedEOF := false
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, _, _ string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				sinkCalled = true
				_, readErr := io.Copy(io.Discard, body)
				if readErr == nil {
					sinkCommittedEOF = true
				}
				return externalexec.CollectedArtifact{}, readErr
			})
			_, err := ValidateAndStreamMediaArtifact(
				context.Background(),
				aicapabilities.VideoGenerate,
				bytes.NewReader(tc.data),
				int64(len(tc.data)),
				"result_video",
				tc.expectedMime,
				1024*1024,
				sink,
			)
			if err == nil {
				t.Fatalf("expected failure for %s", tc.name)
			}
			if !errors.Is(err, ErrInvalidVideoArtifact) || !errors.Is(err, ErrInvalidMediaArtifact) {
				t.Fatalf("%s: expected ErrInvalidVideoArtifact + ErrInvalidMediaArtifact, got %v", tc.name, err)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
				t.Fatalf("%s: reason = %v (ok=%v), want AI_OUTPUT_INVALID", tc.name, reason, ok)
			}
			if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.WireDecode {
				t.Fatalf("%s: diagnostic = %+v (ok=%v), want WireDecode", tc.name, diag, ok)
			}
			if tc.mustSkipSink && sinkCalled {
				t.Fatalf("%s: sink must not be called for non-video static format", tc.name)
			}
			if sinkCommittedEOF {
				t.Fatalf("%s: sink MUST NOT observe clean EOF for invalid video", tc.name)
			}
		})
	}
}

func TestServerAdapter_VideoOutputCollectionAndValidation(t *testing.T) {
	videoTemplate := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: `{
			"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "waves"}},
			"9": {"class_type": "VHS_VideoCombine", "inputs": {"images": ["6", 0]}}
		}`,
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "9", OutputKey: "gifs", ExpectedMimeType: "", Required: true},
		},
	}

	cases := []struct {
		name      string
		outputKey string
		filename  string
		payload   []byte
		wantMime  string
		wantErr   bool
	}{
		{name: "server_valid_mp4_videos_bucket", outputKey: "videos", filename: "clip.mp4", payload: validMP4VideoBytes(), wantMime: "video/mp4"},
		{name: "server_valid_webm_videos_bucket", outputKey: "videos", filename: "clip.webm", payload: validWebMVideoBytes(), wantMime: "video/webm"},
		{name: "server_valid_animated_gif_gifs_bucket", outputKey: "gifs", filename: "clip.gif", payload: buildTestGIF(2), wantMime: "image/gif"},
		{name: "server_valid_animated_webp_images_bucket", outputKey: "images", filename: "clip.webp", payload: buildTestAnimatedWebP(t, 2, false), wantMime: "image/webp"},
		{name: "server_reject_audio_only_mp4", outputKey: "videos", filename: "audio.mp4", payload: audioOnlyMP4Bytes(), wantErr: true},
		{name: "server_reject_audio_only_webm", outputKey: "videos", filename: "audio.webm", payload: audioOnlyWebMBytes(), wantErr: true},
		{name: "server_reject_static_gif", outputKey: "gifs", filename: "still.gif", payload: buildTestGIF(1), wantErr: true},
		{name: "server_reject_static_png", outputKey: "images", filename: "still.png", payload: testPNGPayload, wantErr: true},
		{name: "server_reject_truncated_mp4", outputKey: "videos", filename: "cut.mp4", payload: validMP4VideoBytes()[:48], wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/history/prompt-vid-1":
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{
						"prompt-vid-1": {
							"outputs": {
								"9": {
									"` + tc.outputKey + `": [
										{"filename": "` + tc.filename + `", "subfolder": "vid_out", "type": "output"}
									]
								}
							},
							"status": {"status_str": "success", "completed": true}
						}
					}`))
				case "/view":
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write(tc.payload)
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			bindings := []externalexec.ComfyOutputBinding{
				{OutputSlot: "result_video", NodeID: "9", OutputKey: tc.outputKey, Required: true},
			}
			cap := &externalexec.MediaJobCapture{
				JobID:               "job-srv-vid-" + tc.name,
				CapabilityContract:  aicapabilities.VideoGenerate,
				FrozenAPIPromptJSON: videoTemplate.APIPromptJSON,
				OutputBindings:      bindings,
			}
			adapter := NewServerAdapter()
			defer adapter.Close()
			ep := testSameHostServerEndpoint(srv.URL, 1)

			obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "prompt-vid-1"}, nil)
			if err != nil || obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 {
				t.Fatalf("ObserveMediaJob: obs=%+v err=%v", obs, err)
			}

			var stored []byte
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				b, readErr := io.ReadAll(body)
				if readErr != nil {
					return externalexec.CollectedArtifact{}, readErr
				}
				stored = b
				return externalexec.CollectedArtifact{ArtifactID: "art-srv", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, nil
			})
			collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected CollectMediaArtifacts failure for %s", tc.name)
				}
				if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
				}
				return
			}
			if err != nil {
				t.Fatalf("CollectMediaArtifacts(%s): %v", tc.name, err)
			}
			if len(collected) != 1 || collected[0].MimeType != tc.wantMime || !bytes.Equal(stored, tc.payload) {
				t.Fatalf("collected = %+v, want mime %q", collected, tc.wantMime)
			}
		})
	}
}

func TestV2Adapter_VideoOutputCollectionAndValidation(t *testing.T) {
	videoGraph := `{
		"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "ocean"}},
		"9": {"class_type": "SaveVideo", "inputs": {"video": ["6", 0]}}
	}`

	cases := []struct {
		name      string
		outputKey string
		v2Type    string
		filename  string
		payload   []byte
		wantMime  string
		wantErr   bool
	}{
		{name: "v2_valid_mp4_video_type", outputKey: "videos", v2Type: "video", filename: "out.mp4", payload: validMP4VideoBytes(), wantMime: "video/mp4"},
		{name: "v2_valid_webm_video_type", outputKey: "videos", v2Type: "video", filename: "out.webm", payload: validWebMVideoBytes(), wantMime: "video/webm"},
		{name: "v2_valid_animated_gif", outputKey: "gifs", v2Type: "gif", filename: "out.gif", payload: buildTestGIF(2), wantMime: "image/gif"},
		{name: "v2_valid_animated_webp_image_type", outputKey: "images", v2Type: "image", filename: "out.webp", payload: buildTestAnimatedWebP(t, 2, false), wantMime: "image/webp"},
		{name: "v2_reject_audio_only_mp4", outputKey: "videos", v2Type: "video", filename: "audio.mp4", payload: audioOnlyMP4Bytes(), wantErr: true},
		{name: "v2_reject_audio_only_webm", outputKey: "videos", v2Type: "video", filename: "audio.webm", payload: audioOnlyWebMBytes(), wantErr: true},
		{name: "v2_reject_static_single_frame_gif", outputKey: "gifs", v2Type: "gif", filename: "still.gif", payload: buildTestGIF(1), wantErr: true},
		{name: "v2_reject_static_png", outputKey: "images", v2Type: "image", filename: "still.png", payload: testPNGPayload, wantErr: true},
		{name: "v2_reject_truncated_mp4", outputKey: "videos", v2Type: "video", filename: "cut.mp4", payload: validMP4VideoBytes()[:48], wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var storageAuth string
			signedStorage := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				storageAuth = r.Header.Get("Authorization")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(tc.payload)
			}))
			defer signedStorage.Close()

			v2Origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/v2/jobs/job-v2-vid":
					w.Header().Set("Content-Type", "application/json")
					// Include an unrelated node and an audio sidecar on node 9 to verify clean filtering.
					_, _ = w.Write([]byte(`{
						"id": "job-v2-vid",
						"status": "succeeded",
						"outputs": [
							{"node_id":"99","type":"video","name":"other.mp4","url":"/api/v2/outputs/other"},
							{"node_id":"9","type":"audio","name":"sidecar.wav","url":"/api/v2/outputs/sidecar"},
							{"node_id":"9","type":"` + tc.v2Type + `","name":"` + tc.filename + `","url":"/api/v2/outputs/main"}
						]
					}`))
				case "/api/v2/outputs/main":
					http.Redirect(w, r, signedStorage.URL+"/signed/"+tc.filename, http.StatusFound)
				default:
					http.NotFound(w, r)
				}
			}))
			defer v2Origin.Close()

			pool := x509.NewCertPool()
			pool.AddCert(v2Origin.Certificate())
			pool.AddCert(signedStorage.Certificate())

			adapter := NewV2AdapterWithOptions(V2Options{
				ClientOptions: externalexec.ClientOptions{RootCAs: pool},
				DisableSSE:    true,
			})
			ep := testV2Endpoint(v2Origin.URL, "secret-v2-video-token")
			cap := &externalexec.MediaJobCapture{
				JobID:               "job-v2-vid-" + tc.name,
				CapabilityContract:  aicapabilities.VideoGenerate,
				FrozenAPIPromptJSON: videoGraph,
				OutputBindings: []externalexec.ComfyOutputBinding{
					{OutputSlot: "result_video", NodeID: "9", OutputKey: tc.outputKey, Required: true},
				},
			}

			obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-v2-vid"}, nil)
			if err != nil || obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 {
				t.Fatalf("ObserveMediaJob(%s): obs=%+v err=%v", tc.name, obs, err)
			}

			var stored []byte
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				b, readErr := io.ReadAll(body)
				if readErr != nil {
					return externalexec.CollectedArtifact{}, readErr
				}
				stored = b
				return externalexec.CollectedArtifact{ArtifactID: "art-v2-vid", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, nil
			})
			collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
			if storageAuth != "" {
				t.Fatalf("302 redirect leaked Authorization header to signed storage: %q", storageAuth)
			}
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected CollectMediaArtifacts failure for %s", tc.name)
				}
				if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
				}
				if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.WireDecode {
					t.Fatalf("diag = %+v (ok=%v), want WireDecode", diag, ok)
				}
				return
			}
			if err != nil {
				t.Fatalf("CollectMediaArtifacts(%s): %v", tc.name, err)
			}
			if len(collected) != 1 || collected[0].MimeType != tc.wantMime || !bytes.Equal(stored, tc.payload) {
				t.Fatalf("collected = %+v, want mime %q", collected, tc.wantMime)
			}
		})
	}
}

func TestMP4Iso7CompatibleBrandsAnd64BitFtyp(t *testing.T) {
	baseMP4 := validMP4VideoBytes()
	origFtypLen := binary.BigEndian.Uint32(baseMP4[:4])
	rest := baseMP4[origFtypLen:]

	t.Run("accepts iso7 major brand with valid mp4 compatible brand", func(t *testing.T) {
		var buf bytes.Buffer
		buf.Write(mp4Box("ftyp", []byte("iso7\x00\x00\x02\x00iso7mp41isom")))
		buf.Write(rest)
		if mime, err := SniffMediaMagic(aicapabilities.VideoGenerate, buf.Bytes()); err != nil || mime != "video/mp4" {
			t.Fatalf("SniffMediaMagic(iso7+mp41) = (%q, %v), want video/mp4", mime, err)
		}
		if err := verifyMP4VideoStream(bytes.NewReader(buf.Bytes())); err != nil {
			t.Fatalf("verifyMP4VideoStream(iso7+mp41): %v", err)
		}
	})

	t.Run("rejects iso7 major brand without valid mp4 compatible brand", func(t *testing.T) {
		var buf bytes.Buffer
		buf.Write(mp4Box("ftyp", []byte("iso7\x00\x00\x02\x00iso7heic")))
		buf.Write(rest)
		if _, err := SniffMediaMagic(aicapabilities.VideoGenerate, buf.Bytes()); err == nil {
			t.Fatalf("expected iso7+heic to be rejected")
		}
		if err := verifyMP4VideoStream(bytes.NewReader(buf.Bytes())); err == nil {
			t.Fatalf("expected verifyMP4VideoStream(iso7+heic) to fail")
		}
	})

	t.Run("accepts 64-bit extended ftyp box (boxSize == 1)", func(t *testing.T) {
		ftypPayload := []byte("iso7\x00\x00\x02\x00isomavc1")
		var ftyp64 bytes.Buffer
		_ = binary.Write(&ftyp64, binary.BigEndian, uint32(1))
		ftyp64.WriteString("ftyp")
		_ = binary.Write(&ftyp64, binary.BigEndian, uint64(16+len(ftypPayload)))
		ftyp64.Write(ftypPayload)
		ftyp64.Write(rest)
		if mime, err := SniffMediaMagic(aicapabilities.VideoGenerate, ftyp64.Bytes()); err != nil || mime != "video/mp4" {
			t.Fatalf("SniffMediaMagic(64-bit ftyp) = (%q, %v), want video/mp4", mime, err)
		}
		if err := verifyMP4VideoStream(bytes.NewReader(ftyp64.Bytes())); err != nil {
			t.Fatalf("verifyMP4VideoStream(64-bit ftyp): %v", err)
		}
	})

	t.Run("accepts ffmpeg-style hvc1 HEVC MP4 and rejects HEIF/AVIF/QuickTime", func(t *testing.T) {
		// Valid FFmpeg-style HEVC MP4: major brand hvc1 + compatible isom/mp42 + valid moov/video track.
		var hvc1Buf bytes.Buffer
		hvc1Buf.Write(mp4Box("ftyp", []byte("hvc1\x00\x00\x00\x00isommp42hvc1")))
		hvc1Buf.Write(rest)
		if mime, err := SniffMediaMagic(aicapabilities.VideoGenerate, hvc1Buf.Bytes()); err != nil || mime != "video/mp4" {
			t.Fatalf("SniffMediaMagic(hvc1+isom/mp42) = (%q, %v), want video/mp4", mime, err)
		}
		if err := verifyMP4VideoStream(bytes.NewReader(hvc1Buf.Bytes())); err != nil {
			t.Fatalf("verifyMP4VideoStream(hvc1+isom/mp42): %v", err)
		}

		// Valid Dolby Vision HEVC brand backed by standard MP4 compatible brands also passes uniformly.
		var dvh1Buf bytes.Buffer
		dvh1Buf.Write(mp4Box("ftyp", []byte("dvh1\x00\x00\x00\x00isommp42dvh1")))
		dvh1Buf.Write(rest)
		if mime, err := SniffMediaMagic(aicapabilities.VideoGenerate, dvh1Buf.Bytes()); err != nil || mime != "video/mp4" {
			t.Fatalf("SniffMediaMagic(dvh1+isom/mp42) = (%q, %v), want video/mp4", mime, err)
		}
		if err := verifyMP4VideoStream(bytes.NewReader(dvh1Buf.Bytes())); err != nil {
			t.Fatalf("verifyMP4VideoStream(dvh1+isom/mp42): %v", err)
		}

		// Static HEIF, AVIF, QuickTime qt  , and hvc1/isom poisoned with static image compatible brand MUST fail closed.
		for _, tc := range []struct {
			name string
			ftyp []byte
		}{
			{name: "heic_major", ftyp: []byte("heic\x00\x00\x00\x00mif1isom")},
			{name: "avif_major", ftyp: []byte("avif\x00\x00\x00\x00mif1miafisom")},
			{name: "mif1_major", ftyp: []byte("mif1\x00\x00\x00\x00heicisom")},
			{name: "quicktime_qt", ftyp: []byte("qt  \x00\x00\x02\x00qt  isommp42")},
			{name: "hvc1_with_heic_compat", ftyp: []byte("hvc1\x00\x00\x00\x00isomheic")},
			{name: "isom_with_avif_compat", ftyp: []byte("isom\x00\x00\x02\x00isomavif")},
			{name: "audio_only_m4a", ftyp: []byte("M4A \x00\x00\x00\x00M4A mp42isom")},
			{name: "unknown_brand_no_mp4_compat", ftyp: []byte("xxxx\x00\x00\x00\x00yyyyzzzz")},
		} {
			var bad bytes.Buffer
			bad.Write(mp4Box("ftyp", tc.ftyp))
			bad.Write(rest)
			if mime, err := SniffMediaMagic(aicapabilities.VideoGenerate, bad.Bytes()); err == nil {
				t.Fatalf("case %s: SniffMediaMagic unexpectedly succeeded with mime %q", tc.name, mime)
			}
			if err := verifyMP4VideoStream(bytes.NewReader(bad.Bytes())); err == nil {
				t.Fatalf("case %s: verifyMP4VideoStream unexpectedly succeeded", tc.name)
			}
		}
	})
}

func TestAnimatedGIFCumulativeDecodedPixelCap(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString("GIF89a")
	_ = binary.Write(&buf, binary.LittleEndian, uint16(4000))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(4000))
	buf.Write([]byte{0x80, 0x00, 0x00})
	buf.Write([]byte{0, 0, 0, 255, 255, 255})
	for i := 0; i < 6; i++ {
		buf.WriteByte(0x2C)
		_ = binary.Write(&buf, binary.LittleEndian, uint16(0))
		_ = binary.Write(&buf, binary.LittleEndian, uint16(0))
		_ = binary.Write(&buf, binary.LittleEndian, uint16(4000))
		_ = binary.Write(&buf, binary.LittleEndian, uint16(4000))
		buf.WriteByte(0x00)
		buf.WriteByte(0x02)
		buf.WriteByte(0x00)
	}
	buf.WriteByte(0x3B)

	err := verifyAnimatedGIFStream(bytes.NewReader(buf.Bytes()))
	if err == nil || !strings.Contains(err.Error(), "cumulative decoded pixel cap") {
		t.Fatalf("verifyAnimatedGIFStream(6x 16M px) = %v, want cumulative decoded pixel cap error", err)
	}
}
