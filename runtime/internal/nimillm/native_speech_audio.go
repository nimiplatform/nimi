package nimillm

import (
	"context"
	"encoding/binary"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func nativeSpeechRecordingDuration(ctx context.Context, audio []byte, mimeType string) (float64, error) {
	if mimeType == "audio/wav" {
		// Cloud TTS can produce PCM, A-law and mu-law WAV containers. Their
		// exact frame counts all follow the validated block alignment.
		rate, size, align, _, err := inspectFiniteWAVEncoding(audio, 0)
		if err == nil {
			return float64(size) / float64(uint64(rate)*uint64(align)), nil
		}
	} else if mimeType == "audio/mpeg" {
		_, duration, valid := inspectCompleteMP3(ctx, audio)
		if valid {
			return duration, nil
		}
	}
	if ctx.Err() != nil {
		return 0, ctx.Err()
	}
	return 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
}

// nativeSpeechArtifact checks the returned format and takes file metadata from
// its actual container. Raw mono encodings use the captured native wire rate.
func nativeSpeechArtifact(ctx context.Context, audio []byte, encoding string, rate int32, metadata map[string]any) (*runtimev1.ScenarioArtifact, error) {
	invalid := func() (*runtimev1.ScenarioArtifact, error) {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if len(audio) == 0 || len(audio) > maxJSONOrBinaryResponseBytes {
		return invalid()
	}
	var mime string
	var actualRate, channels int32
	var duration int64
	switch encoding {
	case "wav", "wav_mulaw", "wav_alaw":
		code := uint16(1)
		if encoding == "wav_mulaw" {
			code = 7
		} else if encoding == "wav_alaw" {
			code = 6
		}
		r, size, align, ch, err := inspectFiniteWAVEncoding(audio, code)
		if err != nil || ch != 1 || code == 1 && align != 2 {
			return invalid()
		}
		mime, actualRate, channels, duration = "audio/wav", int32(r), int32(ch), int64(size)*1000/int64(uint64(r)*uint64(align))
	case "mp3":
		r, seconds, ok := inspectCompleteMP3(ctx, audio)
		if !ok {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return invalid()
		}
		mime, actualRate, duration = "audio/mpeg", int32(r), int64(seconds*1000)
	case "pcm", "mulaw", "alaw":
		width := 1
		if encoding == "pcm" {
			width = 2
		}
		if rate <= 0 || len(audio)%width != 0 {
			return invalid()
		}
		mime, actualRate, channels, duration = "audio/"+encoding, rate, 1, int64(len(audio))*1000/int64(rate)/int64(width)
	case "ogg_opus", "ogg_vorbis":
		r, ch, durMs, err := inspectOggAudio(ctx, audio, encoding, 1)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return invalid()
		}
		mime, actualRate, channels, duration = "audio/ogg", r, ch, durMs
	case "flac":
		r, ch, durMs, err := inspectNativeSpeechFLAC(ctx, audio)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return invalid()
		}
		mime, actualRate, channels, duration = "audio/flac", r, ch, durMs
	case "aac":
		r, ch, durMs, err := inspectNativeSpeechAAC(ctx, audio)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return invalid()
		}
		mime, actualRate, channels, duration = "audio/aac", r, ch, durMs
	default:
		return invalid()
	}
	if rate > 0 && rate != actualRate {
		return invalid()
	}
	artifact := BinaryArtifact(mime, audio, metadata)
	artifact.SampleRateHz, artifact.Channels, artifact.DurationMs = actualRate, channels, duration
	return artifact, nil
}

// inspectNativeSpeechFLAC validates real RFC 9639 FLAC container structure:
// "fLaC" marker, mandatory 34-byte STREAMINFO first block with valid block/frame
// bounds and audio parameters, walked metadata block chain terminated by isLast,
// and an initial audio frame header with valid sync, coding fields, sample-rate/
// channel agreement, and matching RFC 9639 CRC-8. Magic-only payloads are rejected.
func inspectNativeSpeechFLAC(ctx context.Context, audio []byte) (int32, int32, int64, error) {
	bad := func(reason string) (int32, int32, int64, error) {
		return 0, 0, 0, fmt.Errorf("invalid native speech FLAC: %s", reason)
	}
	if len(audio) < 48 || len(audio) > maxJSONOrBinaryResponseBytes {
		return bad("length out of bounds")
	}
	if string(audio[:4]) != "fLaC" {
		return bad("missing fLaC marker")
	}

	offset := 4
	var (
		hasStreamInfo bool
		isLast        bool
		sampleRate    int32
		channels      int32
		totalSamples  uint64
	)
	for blockIndex := 0; !isLast; blockIndex++ {
		if ctx != nil && ctx.Err() != nil {
			return 0, 0, 0, ctx.Err()
		}
		if offset+4 > len(audio) {
			return bad("truncated metadata block header")
		}
		hdr := audio[offset]
		isLast = (hdr & 0x80) != 0
		blockType := hdr & 0x7F
		if blockType == 127 {
			return bad("forbidden metadata block type 127")
		}
		blockLen := int(audio[offset+1])<<16 | int(audio[offset+2])<<8 | int(audio[offset+3])
		offset += 4
		if blockLen < 0 || offset+blockLen > len(audio) {
			return bad("truncated metadata block payload")
		}
		if blockIndex == 0 {
			if blockType != 0 || blockLen != 34 {
				return bad("first metadata block must be 34-byte STREAMINFO")
			}
			si := audio[offset : offset+34]
			minBlock := binary.BigEndian.Uint16(si[0:2])
			maxBlock := binary.BigEndian.Uint16(si[2:4])
			if minBlock < 16 || maxBlock < minBlock {
				return bad("invalid STREAMINFO block sizes")
			}
			minFrame := uint32(si[4])<<16 | uint32(si[5])<<8 | uint32(si[6])
			maxFrame := uint32(si[7])<<16 | uint32(si[8])<<8 | uint32(si[9])
			if minFrame > 0 && maxFrame > 0 && maxFrame < minFrame {
				return bad("invalid STREAMINFO frame size bounds")
			}
			packed := binary.BigEndian.Uint64(si[10:18])
			sampleRate = int32((packed >> 44) & 0xFFFFF)
			channels = int32(((packed >> 41) & 0x07) + 1)
			bps := int32(((packed >> 36) & 0x1F) + 1)
			totalSamples = packed & 0xFFFFFFFFF
			if sampleRate <= 0 || sampleRate > 655350 || channels < 1 || channels > 8 || bps < 4 || bps > 32 {
				return bad("invalid STREAMINFO audio parameters")
			}
			hasStreamInfo = true
		} else if blockType == 0 {
			return bad("duplicate STREAMINFO block")
		}
		offset += blockLen
	}
	if !hasStreamInfo || offset >= len(audio) {
		return bad("missing audio frames after metadata")
	}

	// Validate the first FLAC audio frame header structure and CRC-8.
	frame := audio[offset:]
	if len(frame) < 7 {
		return bad("truncated audio frame")
	}
	if frame[0] != 0xFF || (frame[1]&0xFE) != 0xF8 {
		return bad("invalid FLAC frame sync code")
	}
	blockSizeCode := (frame[2] >> 4) & 0x0F
	sampleRateCode := frame[2] & 0x0F
	channelCode := (frame[3] >> 4) & 0x0F
	sampleSizeCode := (frame[3] >> 1) & 0x07
	reservedBit := frame[3] & 0x01
	if blockSizeCode == 0 || sampleRateCode == 0x0F || channelCode > 10 || sampleSizeCode == 3 || sampleSizeCode == 7 || reservedBit != 0 {
		return bad("invalid FLAC frame header fields")
	}
	frameChannels := int32(channelCode + 1)
	if channelCode >= 8 {
		frameChannels = 2
	}
	if frameChannels != channels {
		return bad("FLAC frame channels disagree with STREAMINFO")
	}

	// Decode UTF-8-like coded frame/sample number (1..7 bytes).
	pos := 4
	if pos >= len(frame) {
		return bad("missing FLAC frame number")
	}
	utf8Len, ok := flacUTF8CodedLength(frame[pos])
	if !ok || pos+utf8Len > len(frame) {
		return bad("invalid FLAC UTF-8 coded frame number")
	}
	for i := 1; i < utf8Len; i++ {
		if frame[pos+i]&0xC0 != 0x80 {
			return bad("invalid FLAC UTF-8 continuation byte")
		}
	}
	pos += utf8Len

	// Optional block size bytes.
	switch blockSizeCode {
	case 6:
		pos++
	case 7:
		pos += 2
	}
	if pos > len(frame) {
		return bad("truncated FLAC optional block size")
	}

	// Optional sample rate bytes + STREAMINFO consistency check.
	frameRate := sampleRate
	switch sampleRateCode {
	case 0:
		frameRate = sampleRate
	case 1:
		frameRate = 88200
	case 2:
		frameRate = 176400
	case 3:
		frameRate = 192000
	case 4:
		frameRate = 8000
	case 5:
		frameRate = 16000
	case 6:
		frameRate = 22050
	case 7:
		frameRate = 24000
	case 8:
		frameRate = 32000
	case 9:
		frameRate = 44100
	case 10:
		frameRate = 48000
	case 11:
		frameRate = 96000
	case 12:
		if pos+1 > len(frame) {
			return bad("truncated FLAC 8-bit sample rate")
		}
		frameRate = int32(frame[pos]) * 1000
		pos++
	case 13:
		if pos+2 > len(frame) {
			return bad("truncated FLAC 16-bit sample rate")
		}
		frameRate = int32(binary.BigEndian.Uint16(frame[pos : pos+2]))
		pos += 2
	case 14:
		if pos+2 > len(frame) {
			return bad("truncated FLAC 16-bit deca-Hz sample rate")
		}
		frameRate = int32(binary.BigEndian.Uint16(frame[pos:pos+2])) * 10
		pos += 2
	}
	if frameRate != sampleRate {
		return bad("FLAC frame sample rate disagrees with STREAMINFO")
	}
	// Require header CRC-8 byte plus at least 2 trailing bytes for subframe + CRC-16 footer.
	if pos+3 > len(frame) {
		return bad("truncated FLAC frame header CRC or payload")
	}
	if flacCRC8(frame[:pos]) != frame[pos] {
		return bad("FLAC frame header CRC-8 mismatch")
	}

	var durationMs int64
	if totalSamples > 0 && totalSamples <= (1<<63-1)/1000 {
		durationMs = int64(totalSamples) * 1000 / int64(sampleRate)
	}
	return sampleRate, channels, durationMs, nil
}

func flacUTF8CodedLength(lead byte) (int, bool) {
	switch {
	case lead < 0x80:
		return 1, true
	case lead&0xE0 == 0xC0:
		return 2, true
	case lead&0xF0 == 0xE0:
		return 3, true
	case lead&0xF8 == 0xF0:
		return 4, true
	case lead&0xFC == 0xF8:
		return 5, true
	case lead&0xFE == 0xFC:
		return 6, true
	case lead == 0xFE:
		return 7, true
	default:
		return 0, false
	}
}

func flacCRC8(data []byte) byte {
	var crc byte
	for _, b := range data {
		crc ^= b
		for range 8 {
			if crc&0x80 != 0 {
				crc = (crc << 1) ^ 0x07
			} else {
				crc <<= 1
			}
		}
	}
	return crc
}

var aacADTSSampleRates = [...]int32{
	96000, 88200, 64000, 48000, 44100, 32000,
	24000, 22050, 16000, 12000, 11025, 8000, 7350,
}

// inspectNativeSpeechAAC validates a complete ISO/IEC 13818-7 / 14496-3 ADTS
// AAC frame sequence from byte 0 to EOF: every frame must carry a valid 12-bit
// syncword, layer=0, valid sampling frequency index (0..12), valid channel
// configuration (1..7), consistent rate/channel metadata across all frames,
// positive payload length after header/CRC, and exact EOF alignment with zero
// trailing garbage. Magic-only payloads are rejected.
func inspectNativeSpeechAAC(ctx context.Context, audio []byte) (int32, int32, int64, error) {
	bad := func(reason string) (int32, int32, int64, error) {
		return 0, 0, 0, fmt.Errorf("invalid native speech AAC: %s", reason)
	}
	if len(audio) < 8 || len(audio) > maxJSONOrBinaryResponseBytes {
		return bad("length out of bounds")
	}

	var (
		offset      int
		frames      int
		totalBlocks int64
		sampleRate  int32
		channels    int32
	)
	for offset < len(audio) {
		if ctx != nil && ctx.Err() != nil {
			return 0, 0, 0, ctx.Err()
		}
		if len(audio)-offset < 7 {
			return bad("truncated ADTS frame header")
		}
		h := audio[offset:]
		if h[0] != 0xFF || (h[1]&0xF0) != 0xF0 {
			return bad("invalid ADTS syncword")
		}
		if (h[1]>>1)&0x03 != 0 {
			return bad("invalid ADTS layer bits")
		}
		headerLen := 7
		if h[1]&0x01 == 0 {
			headerLen = 9
		}
		sfIdx := int((h[2] >> 2) & 0x0F)
		if sfIdx >= len(aacADTSSampleRates) {
			return bad("invalid ADTS sampling frequency index")
		}
		chanCfg := int(((h[2] & 0x01) << 2) | ((h[3] >> 6) & 0x03))
		if chanCfg < 1 || chanCfg > 7 {
			return bad("invalid ADTS channel configuration")
		}
		ch := int32(chanCfg)
		if chanCfg == 7 {
			ch = 8
		}
		frameLen := (int(h[3]&0x03) << 11) | (int(h[4]) << 3) | int((h[5]>>5)&0x07)
		if frameLen <= headerLen || offset+frameLen > len(audio) {
			return bad("invalid or truncated ADTS frame length")
		}
		rate := aacADTSSampleRates[sfIdx]
		if frames == 0 {
			sampleRate = rate
			channels = ch
		} else if rate != sampleRate || ch != channels {
			return bad("inconsistent ADTS stream parameters across frames")
		}
		blocks := int64((h[6] & 0x03) + 1)
		totalBlocks += blocks
		frames++
		offset += frameLen
	}
	if frames == 0 || offset != len(audio) {
		return bad("no complete ADTS frames")
	}
	durationMs := totalBlocks * 1024 * 1000 / int64(sampleRate)
	return sampleRate, channels, durationMs, nil
}

// inspectDialectOggAudio validates a complete single-stream Ogg container
// (Opus or Vorbis, 1..2 channels) with full CRC-32 verification and terminal
// granule check for L2 SpeechDialect / MusicDialect outputs.
func inspectDialectOggAudio(ctx context.Context, audio []byte, expectedCodec string) (int32, int32, int64, error) {
	return inspectOggAudio(ctx, audio, expectedCodec, 2)
}

func inspectOggAudio(ctx context.Context, audio []byte, expectedCodec string, maxChannels byte) (int32, int32, int64, error) {
	bad := func() (int32, int32, int64, error) { return 0, 0, 0, fmt.Errorf("invalid Ogg audio container") }
	var serial, sequence uint32
	var firstPacket []byte
	var packetBytes, packets int
	var finalFrames uint64
	var ended, continuing bool
	for offset := 0; offset < len(audio); {
		if ctx != nil && ctx.Err() != nil {
			return 0, 0, 0, ctx.Err()
		}
		if ended || len(audio)-offset < 27 || string(audio[offset:offset+4]) != "OggS" || audio[offset+4] != 0 {
			return bad()
		}
		h := audio[offset:]
		flags, segments := h[5], int(h[26])
		if flags & ^byte(7) != 0 || (flags&1 != 0) != continuing || len(h) < 27+segments {
			return bad()
		}
		if offset == 0 {
			serial = binary.LittleEndian.Uint32(h[14:18])
			if flags&2 == 0 {
				return bad()
			}
		} else if flags&2 != 0 {
			return bad()
		}
		if binary.LittleEndian.Uint32(h[14:18]) != serial || binary.LittleEndian.Uint32(h[18:22]) != sequence {
			return bad()
		}
		sequence++
		size := 27 + segments
		for _, lace := range h[27 : 27+segments] {
			size += int(lace)
		}
		if size > len(h) {
			return bad()
		}
		page := h[:size]
		var crc uint32
		for i, value := range page {
			if i >= 22 && i < 26 {
				value = 0
			}
			crc ^= uint32(value) << 24
			for range 8 {
				if crc&0x80000000 != 0 {
					crc = crc<<1 ^ 0x04c11db7
				} else {
					crc <<= 1
				}
			}
		}
		if crc != binary.LittleEndian.Uint32(h[22:26]) {
			return bad()
		}
		start := 27 + segments
		for _, lace := range h[27 : 27+segments] {
			n := int(lace)
			if packets == 0 {
				if len(firstPacket)+n > 8192 {
					return bad()
				}
				firstPacket = append(firstPacket, h[start:start+n]...)
			}
			packetBytes += n
			start += n
			continuing = lace == 255
			if !continuing {
				if packetBytes == 0 {
					return bad()
				}
				packets++
				packetBytes = 0
			}
		}
		ended = flags&4 != 0
		if ended {
			if continuing {
				return bad()
			}
			finalFrames = binary.LittleEndian.Uint64(h[6:14])
		}
		offset += size
	}
	if !ended || finalFrames == 0 || finalFrames > (1<<63-1)/1000 {
		return bad()
	}
	isOpus := len(firstPacket) >= 19 && string(firstPacket[:8]) == "OpusHead"
	isVorbis := len(firstPacket) == 30 && firstPacket[0] == 1 && string(firstPacket[1:7]) == "vorbis"
	if expectedCodec == "ogg_opus" || expectedCodec == "opus" || (expectedCodec == "" && isOpus) {
		if !isOpus || packets < 3 || firstPacket[8] != 1 || firstPacket[9] < 1 || firstPacket[9] > maxChannels || firstPacket[18] != 0 {
			return bad()
		}
		skip := uint64(binary.LittleEndian.Uint16(firstPacket[10:12]))
		if finalFrames <= skip {
			return bad()
		}
		return 48000, int32(firstPacket[9]), int64(finalFrames-skip) * 1000 / 48000, nil
	}
	if expectedCodec == "ogg_vorbis" || (expectedCodec == "" && isVorbis) {
		if !isVorbis || packets < 4 || binary.LittleEndian.Uint32(firstPacket[7:11]) != 0 || firstPacket[11] < 1 || firstPacket[11] > maxChannels || firstPacket[29]&1 != 1 {
			return bad()
		}
		rate := binary.LittleEndian.Uint32(firstPacket[12:16])
		if rate < 8000 || rate > 48000 {
			return bad()
		}
		return int32(rate), int32(firstPacket[11]), int64(finalFrames) * 1000 / int64(rate), nil
	}
	return bad()
}

// validateDialectSpeechAudio validates real audio container structure for all
// Cloud TTS/Music/SFX wire formats (mp3, opus/ogg_opus/ogg, ogg_vorbis, aac,
// flac, wav/wav_mulaw/wav_alaw, pcm/mulaw/alaw) and returns REJECTION_LAYER_WIRE_DECODE
// on corrupt or magic-only payloads.
func validateDialectSpeechAudio(
	ctx context.Context,
	dialectID string,
	audio []byte,
	format string,
	expectedRate int32,
) (mimeType string, sampleRate int32, channels int32, durationMs int64, err error) {
	if len(audio) == 0 || len(audio) > maxDialectAudioRespBytes {
		return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "audio payload is empty or exceeds maximum bounds", nil)
	}
	fmtNorm := strings.ToLower(strings.TrimSpace(format))
	if fmtNorm == "" {
		fmtNorm = sniffAudioFormatToken(audio)
	}
	switch fmtNorm {
	case "mp3", "mpeg", "audio/mpeg":
		r, seconds, ok := inspectCompleteMP3(ctx, audio)
		if !ok {
			if ctx != nil && ctx.Err() != nil {
				return "", 0, 0, 0, dialectTransportError(ctx, dialectID, ctx.Err())
			}
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "MP3 audio output failed complete frame validation", nil)
		}
		mimeType, sampleRate, channels, durationMs = "audio/mpeg", int32(r), 1, int64(seconds*1000)
	case "wav", "wav_pcm", "audio/wav", "audio/x-wav":
		r, size, align, ch, wavErr := inspectFiniteWAVEncoding(audio, 1)
		if wavErr != nil {
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "WAV audio output failed container validation", wavErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/wav", int32(r), int32(ch), int64(size)*1000/int64(uint64(r)*uint64(align))
	case "wav_mulaw":
		r, size, align, ch, wavErr := inspectFiniteWAVEncoding(audio, 7)
		if wavErr != nil {
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "WAV mu-law audio output failed container validation", wavErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/wav", int32(r), int32(ch), int64(size)*1000/int64(uint64(r)*uint64(align))
	case "wav_alaw":
		r, size, align, ch, wavErr := inspectFiniteWAVEncoding(audio, 6)
		if wavErr != nil {
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "WAV A-law audio output failed container validation", wavErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/wav", int32(r), int32(ch), int64(size)*1000/int64(uint64(r)*uint64(align))
	case "opus", "ogg_opus", "ogg", "audio/ogg", "audio/opus":
		codec := "ogg_opus"
		if fmtNorm == "ogg" || fmtNorm == "audio/ogg" {
			codec = ""
		}
		r, ch, durMs, oggErr := inspectDialectOggAudio(ctx, audio, codec)
		if oggErr != nil {
			if ctx != nil && ctx.Err() != nil {
				return "", 0, 0, 0, dialectTransportError(ctx, dialectID, ctx.Err())
			}
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "Ogg/Opus audio output failed container validation", oggErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/ogg", r, ch, durMs
	case "ogg_vorbis":
		r, ch, durMs, oggErr := inspectDialectOggAudio(ctx, audio, "ogg_vorbis")
		if oggErr != nil {
			if ctx != nil && ctx.Err() != nil {
				return "", 0, 0, 0, dialectTransportError(ctx, dialectID, ctx.Err())
			}
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "Ogg Vorbis audio output failed container validation", oggErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/ogg", r, ch, durMs
	case "flac", "audio/flac", "audio/x-flac":
		r, ch, durMs, flacErr := inspectNativeSpeechFLAC(ctx, audio)
		if flacErr != nil {
			if ctx != nil && ctx.Err() != nil {
				return "", 0, 0, 0, dialectTransportError(ctx, dialectID, ctx.Err())
			}
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "FLAC audio output failed RFC 9639 container validation", flacErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/flac", r, ch, durMs
	case "aac", "audio/aac":
		r, ch, durMs, aacErr := inspectNativeSpeechAAC(ctx, audio)
		if aacErr != nil {
			if ctx != nil && ctx.Err() != nil {
				return "", 0, 0, 0, dialectTransportError(ctx, dialectID, ctx.Err())
			}
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "AAC audio output failed ADTS container validation", aacErr)
		}
		mimeType, sampleRate, channels, durationMs = "audio/aac", r, ch, durMs
	case "pcm", "audio/pcm", "pcm16", "linear16":
		if len(audio)%2 != 0 {
			return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", "PCM16 audio byte length must be even", nil)
		}
		rate := expectedRate
		if rate <= 0 {
			rate = 24000
		}
		mimeType, sampleRate, channels, durationMs = "audio/pcm", rate, 1, int64(len(audio))*1000/int64(rate)/2
	case "mulaw", "ulaw", "audio/mulaw":
		rate := expectedRate
		if rate <= 0 {
			rate = 8000
		}
		mimeType, sampleRate, channels, durationMs = "audio/mulaw", rate, 1, int64(len(audio))*1000/int64(rate)
	case "alaw", "audio/alaw":
		rate := expectedRate
		if rate <= 0 {
			rate = 8000
		}
		mimeType, sampleRate, channels, durationMs = "audio/alaw", rate, 1, int64(len(audio))*1000/int64(rate)
	default:
		return "", 0, 0, 0, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.DialectSurface,
				Dialect: dialectID,
				Field:   "audio_format",
			},
			fmt.Sprintf("unsupported audio format %q", format),
		)
	}
	if expectedRate > 0 && sampleRate > 0 && expectedRate != sampleRate && fmtNorm != "opus" && fmtNorm != "ogg_opus" {
		return "", 0, 0, 0, dialectWireDecodeError(dialectID, "audio", fmt.Sprintf("audio sample rate %d does not match requested %d", sampleRate, expectedRate), nil)
	}
	return mimeType, sampleRate, channels, durationMs, nil
}

func sniffAudioFormatToken(audio []byte) string {
	if len(audio) >= 4 {
		switch {
		case string(audio[:4]) == "RIFF" && len(audio) >= 12 && string(audio[8:12]) == "WAVE":
			return "wav"
		case string(audio[:4]) == "fLaC":
			return "flac"
		case string(audio[:4]) == "OggS":
			return "ogg"
		case string(audio[:3]) == "ID3":
			return "mp3"
		case audio[0] == 0xFF && (audio[1]&0xF6) == 0xF0:
			return "aac"
		case audio[0] == 0xFF && (audio[1]&0xE0) == 0xE0:
			return "mp3"
		}
	}
	return "mp3"
}
