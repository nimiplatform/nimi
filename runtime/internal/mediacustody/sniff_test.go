package mediacustody

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"math"
	"testing"
)

func makePNGBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 0x20, G: 0x80, B: 0xe0, A: 0xff})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

func makeJPEGBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 0xe0, G: 0x40, B: 0x20, A: 0xff})
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatalf("jpeg.Encode: %v", err)
	}
	return buf.Bytes()
}

func makeGIFBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	pal := color.Palette{color.Black, color.White}
	img := image.NewPaletted(image.Rect(0, 0, w, h), pal)
	img.SetColorIndex(0, 0, 1)
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatalf("gif.Encode: %v", err)
	}
	return buf.Bytes()
}

func makeWebPBytes(t *testing.T) []byte {
	t.Helper()
	raw, err := base64.StdEncoding.DecodeString("UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoCAAIAAUAmJQBOl0AAjNAA/vmo78WxSG5nxC72MKAAAA==")
	if err != nil {
		t.Fatalf("decode test webp: %v", err)
	}
	return raw
}

func makeMP4Bytes() []byte {
	// 20-byte ftyp box (isom) + 8-byte empty moov placeholder.
	b := make([]byte, 28)
	binary.BigEndian.PutUint32(b[0:4], 20)
	copy(b[4:8], "ftyp")
	copy(b[8:12], "isom")
	binary.BigEndian.PutUint32(b[12:16], 0x00000200)
	copy(b[16:20], "mp41")
	binary.BigEndian.PutUint32(b[20:24], 8)
	copy(b[24:28], "free")
	return b
}

func makeWebMBytes() []byte {
	// Minimal EBML header carrying DocType "webm".
	return []byte{
		0x1A, 0x45, 0xDF, 0xA3, 0x9F,
		0x42, 0x86, 0x81, 0x01,
		0x42, 0x82, 0x84, 'w', 'e', 'b', 'm',
	}
}

func makePCM16WAVBytes() []byte {
	// Valid RIFF/WAVE PCM16 header (NOT canonical float32).
	var buf bytes.Buffer
	dataSize := uint32(16)
	riffSize := uint32(36 + dataSize)
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, riffSize)
	buf.WriteString("WAVE")
	buf.WriteString("fmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1)) // PCM16
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16000))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(32000))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, dataSize)
	buf.Write(make([]byte, dataSize))
	return buf.Bytes()
}

func makeCanonicalFloat32WAVBytes(sampleRate uint32, channels uint16, frames uint32) []byte {
	dataBytes := frames * uint32(channels) * 4
	// Header: RIFF(12) + fmt(24) + fact(12) + data_hdr(8) + dataBytes = 56 + dataBytes
	riffSize := uint32(4 + 24 + 12 + 8 + dataBytes)
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, riffSize)
	buf.WriteString("WAVE")
	// fmt chunk (16 bytes payload, IEEE float32 = 3)
	buf.WriteString("fmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(3)) // IEEE float
	_ = binary.Write(&buf, binary.LittleEndian, channels)
	_ = binary.Write(&buf, binary.LittleEndian, sampleRate)
	_ = binary.Write(&buf, binary.LittleEndian, sampleRate*uint32(channels)*4)
	_ = binary.Write(&buf, binary.LittleEndian, channels*4)
	_ = binary.Write(&buf, binary.LittleEndian, uint16(32))
	// fact chunk
	buf.WriteString("fact")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(4))
	_ = binary.Write(&buf, binary.LittleEndian, frames)
	// data chunk
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, dataBytes)
	for i := uint32(0); i < frames*uint32(channels); i++ {
		_ = binary.Write(&buf, binary.LittleEndian, math.Float32bits(0.25))
	}
	return buf.Bytes()
}

func makeMP3ID3Bytes() []byte {
	return []byte{'I', 'D', '3', 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00}
}

func makeMP3RawFrameBytes() []byte {
	// MPEG1 Layer III, 128kbps, 44.1kHz sync frame header.
	return []byte{0xFF, 0xFB, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00}
}

func makeFLACBytes() []byte {
	return []byte{'f', 'L', 'a', 'C', 0x00, 0x00, 0x00, 0x22, 0x10, 0x00}
}

func makeOGGBytes() []byte {
	return []byte{'O', 'g', 'g', 'S', 0x00, 0x02, 0x00, 0x00, 0x00, 0x00}
}

func makePDFBytes() []byte {
	return []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
}

func makeMIDIBytes() []byte {
	return []byte{'M', 'T', 'h', 'd', 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x01, 0x01, 0xe0}
}

func makeABCScoreBytes() []byte {
	return []byte("X:1\nT:Test Tune\nM:4/4\nK:C\nCDEF GABc|\n")
}

func TestSniffAllRequiredContainers(t *testing.T) {
	cases := []struct {
		name         string
		payload      []byte
		declaredMIME string
		role         Role
		wantMIME     string
		wantKind     MediaKind
	}{
		{"png", makePNGBytes(t, 4, 3), "image/png", RoleReference, "image/png", MediaKindImage},
		{"jpeg", makeJPEGBytes(t, 8, 6), "image/jpeg", RoleReference, "image/jpeg", MediaKindImage},
		{"webp", makeWebPBytes(t), "image/webp", RoleReference, "image/webp", MediaKindImage},
		{"gif", makeGIFBytes(t, 5, 5), "image/gif", RoleReference, "image/gif", MediaKindImage},
		{"mp4", makeMP4Bytes(), "video/mp4", RoleSource, "video/mp4", MediaKindVideo},
		{"webm video", makeWebMBytes(), "video/webm", RoleSource, "video/webm", MediaKindVideo},
		{"webm audio", makeWebMBytes(), "audio/webm", RoleSource, "audio/webm", MediaKindAudio},
		{"wav", makePCM16WAVBytes(), "audio/wav", RoleSource, "audio/wav", MediaKindAudio},
		{"mp3 id3", makeMP3ID3Bytes(), "audio/mpeg", RoleSource, "audio/mpeg", MediaKindAudio},
		{"mp3 raw frame", makeMP3RawFrameBytes(), "audio/mpeg", RoleSource, "audio/mpeg", MediaKindAudio},
		{"flac", makeFLACBytes(), "audio/flac", RoleSource, "audio/flac", MediaKindAudio},
		{"ogg", makeOGGBytes(), "audio/ogg", RoleSource, "audio/ogg", MediaKindAudio},
		{"pdf", makePDFBytes(), "application/pdf", RoleSource, "application/pdf", MediaKindDocument},
		{"midi score", makeMIDIBytes(), "audio/midi", RoleScore, "audio/midi", MediaKindScore},
		{"abc score", makeABCScoreBytes(), "text/vnd.abc", RoleScore, "text/vnd.abc", MediaKindScore},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotMIME, ok := sniffContainerMIME(tc.payload, tc.declaredMIME, tc.role, "")
			if !ok {
				t.Fatalf("sniffContainerMIME failed for %s", tc.name)
			}
			if gotMIME != tc.wantMIME {
				t.Fatalf("got MIME %q, want %q", gotMIME, tc.wantMIME)
			}
			if gotKind := mediaKindFromMIME(gotMIME, tc.role); gotKind != tc.wantKind {
				t.Fatalf("got MediaKind %q, want %q", gotKind, tc.wantKind)
			}
		})
	}
}

func TestInspectImageBytesAndTruncatedRejection(t *testing.T) {
	pngData := makePNGBytes(t, 12, 7)
	w, h, err := inspectImageBytes(pngData, "image/png")
	if err != nil || w != 12 || h != 7 {
		t.Fatalf("inspectImageBytes(png) = (%d, %d, %v), want (12, 7, nil)", w, h, err)
	}
	// Truncated PNG (has signature + IHDR only, missing IDAT/IEND) must fail.
	if _, _, err := inspectImageBytes(pngData[:33], "image/png"); err == nil {
		t.Fatal("expected truncated PNG to fail inspectImageBytes")
	}

	webpData := makeWebPBytes(t)
	w, h, err = inspectImageBytes(webpData, "image/webp")
	if err != nil || w != 2 || h != 2 {
		t.Fatalf("inspectImageBytes(webp) = (%d, %d, %v), want (2, 2, nil)", w, h, err)
	}

	gotMIME, sw, sh, err := SniffImageBytes(pngData, "image/png")
	if err != nil || gotMIME != "image/png" || sw != 12 || sh != 7 {
		t.Fatalf("SniffImageBytes(png) = (%q, %d, %d, %v), want (image/png, 12, 7, nil)", gotMIME, sw, sh, err)
	}
	if _, _, _, err := SniffImageBytes(pngData, "image/jpeg"); err == nil {
		t.Fatal("expected declared/sniffed MIME mismatch to fail SniffImageBytes")
	}
	if _, _, _, err := SniffImageBytes([]byte("plain-text"), "image/png"); err == nil {
		t.Fatal("expected non-image bytes to fail SniffImageBytes")
	}
}

func TestInspectCanonicalWAV(t *testing.T) {
	valid := makeCanonicalFloat32WAVBytes(16000, 1, 32)
	info, err := inspectCanonicalWAV(bytes.NewReader(valid), int64(len(valid)))
	if err != nil {
		t.Fatalf("expected canonical WAV to pass: %v", err)
	}
	if info.SampleRateHz != 16000 || info.Channels != 1 || info.FrameCount != 32 || info.DataOffset != 56 {
		t.Fatalf("unexpected canonical WAV info: %+v", info)
	}

	pcm16 := makePCM16WAVBytes()
	if _, err := inspectCanonicalWAV(bytes.NewReader(pcm16), int64(len(pcm16))); err == nil {
		t.Fatal("expected PCM16 WAV to be rejected by inspectCanonicalWAV")
	}
}
