package mediacustody

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"strings"
	"unicode/utf8"

	_ "golang.org/x/image/webp"
)

const (
	sniffWindowBytes  = 512
	maxImageDimension = 1 << 15 // 32768 px per side
	maxImagePixels    = 64 << 20
	minWAVSampleRate  = 8000
	maxWAVSampleRate  = 96000
	maxWAVSeconds     = 600
	minCanonicalWAV   = 58
)

// NormalizeMIME lowercases a MIME type, strips parameters, and normalizes
// common aliases to Nimi's canonical MIME vocabulary.
func NormalizeMIME(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	mediaType, _, err := mime.ParseMediaType(trimmed)
	if err != nil {
		if idx := strings.IndexByte(trimmed, ';'); idx >= 0 {
			trimmed = trimmed[:idx]
		}
		mediaType = strings.TrimSpace(trimmed)
	}
	lower := strings.ToLower(strings.TrimSpace(mediaType))
	switch lower {
	case "image/jpg":
		return "image/jpeg"
	case "audio/x-wav", "audio/wave", "audio/vnd.wave":
		return "audio/wav"
	case "audio/mp3", "audio/x-mpeg":
		return "audio/mpeg"
	case "audio/x-flac":
		return "audio/flac"
	case "audio/x-ogg", "application/ogg":
		return "audio/ogg"
	case "audio/x-midi", "audio/mid":
		return "audio/midi"
	default:
		return lower
	}
}

func mimeEquivalent(declared, sniffed string) bool {
	d := NormalizeMIME(declared)
	s := NormalizeMIME(sniffed)
	if d == "" || d == "application/octet-stream" {
		return true
	}
	if d == s {
		return true
	}
	// WebM containers share identical EBML DocType "webm" for video/webm and audio/webm.
	if (d == "audio/webm" && s == "video/webm") || (d == "video/webm" && s == "audio/webm") {
		return true
	}
	// ABC scores may be uploaded as text/plain or text/vnd.abc.
	if s == "text/vnd.abc" && (d == "text/plain" || d == "text/x-abc") {
		return true
	}
	return false
}

// IsWebMVideo checks the same bounded EBML signature used at media admission.
func IsWebMVideo(data []byte) bool {
	head := data[:min(len(data), sniffWindowBytes)]
	detected, ok := sniffContainerMIME(head, "video/webm", RoleSource, MediaKindVideo)
	return ok && detected == "video/webm"
}

// SniffAudioBytes verifies that inline audio bytes match a recognized audio
// container signature and are compatible with declaredMIME (if non-empty).
func SniffAudioBytes(payload []byte, declaredMIME string) (string, error) {
	if len(payload) == 0 {
		return "", fmt.Errorf("audio payload is empty")
	}
	head := payload
	if len(head) > sniffWindowBytes {
		head = head[:sniffWindowBytes]
	}
	sniffed, ok := sniffContainerMIME(head, declaredMIME, RoleSource, MediaKindAudio)
	if !ok || !strings.HasPrefix(sniffed, "audio/") {
		return "", fmt.Errorf("unrecognized audio container signature")
	}
	if !mimeEquivalent(declaredMIME, sniffed) {
		return "", fmt.Errorf("declared MIME %q mismatches sniffed container %q", declaredMIME, sniffed)
	}
	return sniffed, nil
}

// SniffImageBytes verifies that image bytes match a recognized image container
// signature, are compatible with declaredMIME (if non-empty), decode completely,
// and return their actual pixel dimensions.
func SniffImageBytes(payload []byte, declaredMIME string) (string, int32, int32, error) {
	if len(payload) == 0 {
		return "", 0, 0, fmt.Errorf("image payload is empty")
	}
	head := payload
	if len(head) > sniffWindowBytes {
		head = head[:sniffWindowBytes]
	}
	sniffed, ok := sniffContainerMIME(head, declaredMIME, RoleSource, MediaKindImage)
	if !ok || !strings.HasPrefix(sniffed, "image/") {
		return "", 0, 0, fmt.Errorf("unrecognized image container signature")
	}
	if !mimeEquivalent(declaredMIME, sniffed) {
		return "", 0, 0, fmt.Errorf("declared MIME %q mismatches sniffed container %q", declaredMIME, sniffed)
	}
	width, height, err := inspectImageBytes(payload, sniffed)
	if err != nil {
		return "", 0, 0, err
	}
	return sniffed, width, height, nil
}

// sniffContainerMIME detects the real media container from leading magic bytes
// without performing any network calls or relying on net/http.
func sniffContainerMIME(head []byte, declaredMIME string, role Role, declaredKind MediaKind) (string, bool) {
	if len(head) == 0 {
		return "", false
	}
	declared := NormalizeMIME(declaredMIME)

	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if len(head) >= 8 && bytes.Equal(head[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return "image/png", true
	}
	// JPEG: FF D8 FF
	if len(head) >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF {
		return "image/jpeg", true
	}
	// GIF: GIF87a / GIF89a
	if len(head) >= 6 && (bytes.Equal(head[:6], []byte("GIF87a")) || bytes.Equal(head[:6], []byte("GIF89a"))) {
		return "image/gif", true
	}
	// RIFF containers: WebP (RIFF....WEBP) or WAV (RIFF....WAVE)
	if len(head) >= 12 && bytes.Equal(head[:4], []byte("RIFF")) {
		if bytes.Equal(head[8:12], []byte("WEBP")) {
			return "image/webp", true
		}
		if bytes.Equal(head[8:12], []byte("WAVE")) {
			return "audio/wav", true
		}
	}
	// PDF: %PDF-
	if len(head) >= 5 && bytes.Equal(head[:5], []byte("%PDF-")) {
		return "application/pdf", true
	}
	// FLAC: fLaC
	if len(head) >= 4 && bytes.Equal(head[:4], []byte("fLaC")) {
		return "audio/flac", true
	}
	// OGG: OggS + stream version 0x00
	if len(head) >= 5 && bytes.Equal(head[:4], []byte("OggS")) && head[4] == 0x00 {
		return "audio/ogg", true
	}
	// WebM / EBML: 1A 45 DF A3 with "webm" DocType inside EBML header
	if len(head) >= 4 && bytes.Equal(head[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}) {
		scanEnd := min(len(head), 128)
		if bytes.Contains(bytes.ToLower(head[:scanEnd]), []byte("webm")) {
			if declared == "audio/webm" || declaredKind == MediaKindAudio {
				return "audio/webm", true
			}
			return "video/webm", true
		}
	}
	// ISO BMFF / MP4: box size + "ftyp" + 4-byte printable major brand
	if len(head) >= 12 && bytes.Equal(head[4:8], []byte("ftyp")) {
		boxSize := binary.BigEndian.Uint32(head[:4])
		if (boxSize == 0 || boxSize == 1 || boxSize >= 12) && isPrintableASCII4(head[8:12]) {
			brand := strings.ToLower(string(head[8:12]))
			switch brand {
			case "qt  ":
				return "video/quicktime", true
			case "m4a ", "m4b ", "m4p ", "f4a ", "f4b ":
				return "audio/mp4", true
			default:
				return "video/mp4", true
			}
		}
	}
	// ADTS sync, layer, frequency index and declared frame length.
	if len(head) >= 7 && head[0] == 0xff && head[1]&0xf6 == 0xf0 && (head[2]>>2)&15 < 13 {
		headerSize := 9 - 2*int(head[1]&1)
		frameSize := int(head[3]&3)<<11 | int(head[4])<<3 | int(head[5]>>5)
		if frameSize > headerSize {
			return "audio/aac", true
		}
	}
	// MP3: ID3v2 header or raw MPEG audio frame sync
	if isMP3Header(head) {
		return "audio/mpeg", true
	}
	// MIDI: MThd + header length 6
	if len(head) >= 8 && bytes.Equal(head[:4], []byte("MThd")) && binary.BigEndian.Uint32(head[4:8]) == 6 {
		return "audio/midi", true
	}
	// ABC music score text when role or media_kind is score.
	if (role == RoleScore || declaredKind == MediaKindScore) && looksLikeABCScore(head) {
		return "text/vnd.abc", true
	}
	return "", false
}

func isPrintableASCII4(b []byte) bool {
	if len(b) < 4 {
		return false
	}
	for i := 0; i < 4; i++ {
		if b[i] < 0x20 || b[i] > 0x7e {
			return false
		}
	}
	return true
}

func isMP3Header(head []byte) bool {
	// ID3v2 tag header: "ID3" + major/rev < 0xFF + synchsafe 28-bit size bytes.
	if len(head) >= 10 && bytes.Equal(head[:3], []byte("ID3")) &&
		head[3] < 0xFF && head[4] < 0xFF &&
		(head[6]&0x80) == 0 && (head[7]&0x80) == 0 && (head[8]&0x80) == 0 && (head[9]&0x80) == 0 {
		return true
	}
	// Raw MPEG audio frame sync: 11 sync bits set, valid version, layer, bitrate, sample rate.
	if len(head) >= 4 && head[0] == 0xFF && (head[1]&0xE0) == 0xE0 {
		version := (head[1] >> 3) & 0x03
		layer := (head[1] >> 1) & 0x03
		bitrateIdx := (head[2] >> 4) & 0x0F
		sampleRateIdx := (head[2] >> 2) & 0x03
		if version != 0x01 && layer != 0x00 && bitrateIdx != 0x0F && sampleRateIdx != 0x03 {
			return true
		}
	}
	return false
}

func looksLikeABCScore(head []byte) bool {
	if bytes.IndexByte(head, 0) >= 0 || !utf8.Valid(head) {
		return false
	}
	text := strings.TrimSpace(string(head))
	if text == "" {
		return false
	}
	hasX := strings.HasPrefix(text, "X:") || strings.Contains(text, "\nX:")
	hasKeyOrTitle := strings.Contains(text, "\nK:") || strings.Contains(text, "\nT:") || strings.HasPrefix(text, "K:")
	return hasX && hasKeyOrTitle
}

func mediaKindFromMIME(mimeType string, role Role) MediaKind {
	m := NormalizeMIME(mimeType)
	if role == RoleScore && (m == "audio/midi" || m == "text/vnd.abc") {
		return MediaKindScore
	}
	switch {
	case strings.HasPrefix(m, "image/"):
		return MediaKindImage
	case strings.HasPrefix(m, "video/"):
		return MediaKindVideo
	case m == "audio/midi" || m == "text/vnd.abc":
		return MediaKindScore
	case strings.HasPrefix(m, "audio/"):
		return MediaKindAudio
	case m == "application/pdf":
		return MediaKindDocument
	default:
		return ""
	}
}

func mimeAllowed(allowed []string, actualMIME string, kind MediaKind) bool {
	if len(allowed) == 0 {
		return true
	}
	actual := NormalizeMIME(actualMIME)
	// Wildcard MIME derived from extensionless https_url (e.g. "image/*"):
	// verify at least one allowed pattern matches the declared kind prefix.
	if strings.HasSuffix(actual, "/*") {
		prefix := strings.TrimSuffix(actual, "*")
		for _, candidate := range allowed {
			norm := NormalizeMIME(candidate)
			if norm == actual || norm == "*/*" || strings.HasPrefix(norm, prefix) {
				return true
			}
		}
		return false
	}
	for _, candidate := range allowed {
		norm := NormalizeMIME(candidate)
		if norm == "" {
			continue
		}
		if norm == "*/*" || norm == actual {
			return true
		}
		if strings.HasSuffix(norm, "/*") {
			prefix := strings.TrimSuffix(norm, "*")
			if strings.HasPrefix(actual, prefix) {
				return true
			}
		}
	}
	_ = kind
	return false
}

// inspectImageBytes validates image container integrity and extracts dimensions.
// Truncated, corrupt, format-mismatched, or decompression-bomb images fail.
func inspectImageBytes(payload []byte, expectedMIME string) (int32, int32, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(payload))
	if err != nil {
		return 0, 0, fmt.Errorf("decode image config: %w", err)
	}
	if "image/"+format != NormalizeMIME(expectedMIME) {
		return 0, 0, fmt.Errorf("decoded image format %q mismatches expected %q", format, expectedMIME)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxImageDimension || cfg.Height > maxImageDimension || int64(cfg.Width)*int64(cfg.Height) > maxImagePixels {
		return 0, 0, fmt.Errorf("image dimensions %dx%d out of safe bounds", cfg.Width, cfg.Height)
	}
	// Animated WebP (VP8X animation bit set) is not decoded by x/image/webp.Decode,
	// so verify exact RIFF length framing when animated; all static images must decode completely.
	if format == "webp" && isAnimatedWebP(payload) {
		if len(payload) < 12 || int64(binary.LittleEndian.Uint32(payload[4:8]))+8 != int64(len(payload)) {
			return 0, 0, fmt.Errorf("truncated animated webp container")
		}
		return int32(cfg.Width), int32(cfg.Height), nil
	}
	if _, _, err := image.Decode(bytes.NewReader(payload)); err != nil {
		return 0, 0, fmt.Errorf("decode image body: %w", err)
	}
	return int32(cfg.Width), int32(cfg.Height), nil
}

func isAnimatedWebP(payload []byte) bool {
	if len(payload) < 21 || !bytes.Equal(payload[:4], []byte("RIFF")) || !bytes.Equal(payload[8:12], []byte("WEBP")) {
		return false
	}
	if !bytes.Equal(payload[12:16], []byte("VP8X")) {
		return false
	}
	// VP8X flags byte is at offset 20; bit 1 (0x02) indicates Animation.
	return (payload[20] & 0x02) != 0
}

// validCanonicalAudio checks invariants matching runtimeartifact/canonical_audio.go.
func validCanonicalAudio(info *CanonicalAudio, sizeBytes int64) bool {
	if info == nil {
		return false
	}
	return info.SampleRateHz >= minWAVSampleRate &&
		info.SampleRateHz <= maxWAVSampleRate &&
		(info.Channels == 1 || info.Channels == 2) &&
		info.FrameCount > 0 &&
		info.FrameCount <= uint64(info.SampleRateHz)*maxWAVSeconds &&
		info.DataOffset >= 44 &&
		info.DataOffset <= sizeBytes &&
		int64(info.FrameCount)*int64(info.Channels)*4 <= sizeBytes-info.DataOffset
}

// inspectCanonicalWAV verifies a canonical float32 PCM RIFF/WAVE file/buffer
// matching audiomedia.InspectCanonical invariants.
func inspectCanonicalWAV(r io.ReaderAt, size int64) (*CanonicalAudio, error) {
	if size < minCanonicalWAV {
		return nil, fmt.Errorf("canonical wav too small")
	}
	var header [12]byte
	if _, err := r.ReadAt(header[:], 0); err != nil {
		return nil, fmt.Errorf("read wav header: %w", err)
	}
	if string(header[:4]) != "RIFF" || string(header[8:12]) != "WAVE" || int64(binary.LittleEndian.Uint32(header[4:8]))+8 != size {
		return nil, fmt.Errorf("not a complete RIFF/WAVE container")
	}
	info := &CanonicalAudio{}
	var dataBytes, factFrames uint32
	haveFormat, haveData, haveFact := false, false, false
	for offset := int64(12); offset < size; {
		var chunk [8]byte
		if _, err := r.ReadAt(chunk[:], offset); err != nil {
			return nil, fmt.Errorf("read wav chunk header: %w", err)
		}
		chunkSize := binary.LittleEndian.Uint32(chunk[4:8])
		payloadOffset := offset + 8
		next := payloadOffset + int64(chunkSize) + int64(chunkSize&1)
		if next > size {
			return nil, fmt.Errorf("wav chunk exceeds file length")
		}
		switch string(chunk[:4]) {
		case "fmt ":
			if haveFormat || (chunkSize != 16 && chunkSize != 18 && chunkSize != 40) {
				return nil, fmt.Errorf("invalid wav fmt chunk")
			}
			var format [40]byte
			if _, err := r.ReadAt(format[:chunkSize], payloadOffset); err != nil {
				return nil, fmt.Errorf("read wav fmt chunk: %w", err)
			}
			encoding := binary.LittleEndian.Uint16(format[:2])
			if encoding == 0xfffe && chunkSize == 40 {
				floatGUID := [16]byte{3, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113}
				if binary.LittleEndian.Uint16(format[16:18]) != 22 || binary.LittleEndian.Uint16(format[18:20]) != 32 || [16]byte(format[24:40]) != floatGUID {
					return nil, fmt.Errorf("wav extensible format is not float32")
				}
			} else if encoding != 3 || chunkSize == 40 || (chunkSize == 18 && binary.LittleEndian.Uint16(format[16:18]) != 0) {
				return nil, fmt.Errorf("wav encoding is not float32 PCM")
			}
			info.Channels = binary.LittleEndian.Uint16(format[2:4])
			info.SampleRateHz = binary.LittleEndian.Uint32(format[4:8])
			bitsPerSample := binary.LittleEndian.Uint16(format[14:16])
			blockAlign := binary.LittleEndian.Uint16(format[12:14])
			byteRate := binary.LittleEndian.Uint32(format[8:12])
			if info.SampleRateHz < minWAVSampleRate || info.SampleRateHz > maxWAVSampleRate ||
				(info.Channels != 1 && info.Channels != 2) ||
				bitsPerSample != 32 ||
				blockAlign != info.Channels*4 ||
				byteRate != info.SampleRateHz*uint32(info.Channels)*4 {
				return nil, fmt.Errorf("wav sample format outside canonical profile")
			}
			haveFormat = true
		case "data":
			if haveData || chunkSize == 0 {
				return nil, fmt.Errorf("wav must contain one non-empty data chunk")
			}
			info.DataOffset = payloadOffset
			dataBytes = chunkSize
			haveData = true
		case "fact":
			if haveFact || chunkSize != 4 {
				return nil, fmt.Errorf("invalid canonical wav fact chunk")
			}
			var fact [4]byte
			if _, err := r.ReadAt(fact[:], payloadOffset); err != nil {
				return nil, fmt.Errorf("read wav fact chunk: %w", err)
			}
			factFrames = binary.LittleEndian.Uint32(fact[:])
			haveFact = true
		}
		offset = next
	}
	if !haveFormat || !haveData || !haveFact || dataBytes%uint32(info.Channels*4) != 0 {
		return nil, fmt.Errorf("incomplete canonical wav chunks")
	}
	info.FrameCount = uint64(dataBytes) / uint64(info.Channels*4)
	if uint64(factFrames) != info.FrameCount || !validCanonicalAudio(info, size) {
		return nil, fmt.Errorf("canonical wav frame count mismatch")
	}
	return info, nil
}

func extensionForMIME(mimeType string) string {
	switch NormalizeMIME(mimeType) {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "video/mp4":
		return ".mp4"
	case "video/quicktime":
		return ".mov"
	case "audio/aac":
		return ".aac"
	case "video/webm":
		return ".webm"
	case "audio/wav":
		return ".wav"
	case "audio/mpeg":
		return ".mp3"
	case "audio/mp4":
		return ".m4a"
	case "audio/flac":
		return ".flac"
	case "audio/ogg":
		return ".ogg"
	case "audio/webm":
		return ".webm"
	case "audio/midi":
		return ".mid"
	case "application/pdf":
		return ".pdf"
	case "text/vnd.abc":
		return ".abc"
	default:
		return ".bin"
	}
}
