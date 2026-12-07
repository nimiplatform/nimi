package nimillm

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"testing"
)

func cosyVoiceWAVForTest(streaming, extraChunks bool) ([]byte, int) {
	chunk := func(id string, data []byte) []byte {
		b := make([]byte, 8+len(data)+len(data)%2)
		copy(b, id)
		binary.LittleEndian.PutUint32(b[4:8], uint32(len(data)))
		copy(b[8:], data)
		return b
	}
	fmtPCM := make([]byte, 16)
	binary.LittleEndian.PutUint16(fmtPCM, 1)
	binary.LittleEndian.PutUint16(fmtPCM[2:], 1)
	binary.LittleEndian.PutUint32(fmtPCM[4:], 24000)
	binary.LittleEndian.PutUint32(fmtPCM[8:], 48000)
	binary.LittleEndian.PutUint16(fmtPCM[12:], 2)
	binary.LittleEndian.PutUint16(fmtPCM[14:], 16)
	b := append([]byte("RIFF\x00\x00\x00\x00WAVE"), chunk("fmt ", fmtPCM)...)
	if extraChunks {
		b = append(b, chunk("JUNK", []byte{1, 2, 3})...)
	}
	dataOffset := len(b)
	pcm := make([]byte, 60000)
	for i := 0; i < len(pcm); i++ {
		pcm[i] = byte(i * 7)
	}
	b = append(b, chunk("data", pcm)...)
	binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-8))
	if streaming {
		binary.LittleEndian.PutUint32(b[4:8], dashScopeStreamingWAVDataSize+uint32(dataOffset))
		binary.LittleEndian.PutUint32(b[dataOffset+4:dataOffset+8], dashScopeStreamingWAVDataSize)
	} else if extraChunks {
		b = append(b, chunk("LIST", []byte("INFO"))...)
		binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-8))
	}
	return b, dataOffset
}

func TestCosyVoiceWAVFinalizesOnlyKnownStreamingLengths(t *testing.T) {
	for _, extra := range []bool{false, true} {
		input, offset := cosyVoiceWAVForTest(true, extra)
		original := append([]byte(nil), input...)
		result, err := finishCompletedDashScopeWAV(input)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(input, original) {
			t.Fatal("source bytes mutated")
		}
		if int(binary.LittleEndian.Uint32(result[4:8]))+8 != len(result) || int(binary.LittleEndian.Uint32(result[offset+4:offset+8])) != len(result)-offset-8 {
			t.Fatal("finite lengths differ from actual bytes")
		}
		for i := range result {
			if i >= 4 && i < 8 || i >= offset+4 && i < offset+8 {
				continue
			}
			if result[i] != input[i] {
				t.Fatalf("PCM/format/other chunk changed at %d", i)
			}
		}
		if _, _, _, err := inspectFiniteMonoPCMWAV(result); err != nil {
			t.Fatalf("finite media consumer rejected output: %v", err)
		}
	}
	for _, extra := range []bool{false, true} {
		input, _ := cosyVoiceWAVForTest(false, extra)
		result, err := finishCompletedDashScopeWAV(input)
		if err != nil || !bytes.Equal(input, result) || &input[0] != &result[0] {
			t.Fatalf("valid finite container changed: %v", err)
		}
	}
}

func TestCosyVoiceWAVRejectsUnknownMixedAndTruncatedContainers(t *testing.T) {
	for name, mutate := range map[string]func([]byte, int) []byte{
		"unknown riff":         func(b []byte, _ int) []byte { binary.LittleEndian.PutUint32(b[4:8], 0xffffffff); return b },
		"unknown data":         func(b []byte, o int) []byte { binary.LittleEndian.PutUint32(b[o+4:o+8], 0xffffffff); return b },
		"mixed finite riff":    func(b []byte, _ int) []byte { binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-8)); return b },
		"incomplete sample":    func(b []byte, _ int) []byte { return b[:len(b)-1] },
		"truncated header":     func(b []byte, _ int) []byte { return b[:35] },
		"bad byte rate":        func(b []byte, _ int) []byte { b[28] = 0; return b },
		"unsupported encoding": func(b []byte, _ int) []byte { b[20] = 3; return b },
		"ambiguous stream padding": func(b []byte, _ int) []byte {
			b[34] = 8
			b[32] = 1
			binary.LittleEndian.PutUint32(b[28:32], 24000)
			return b
		},
		"incomplete fmt extension": func(b []byte, _ int) []byte { binary.LittleEndian.PutUint32(b[16:20], 17); return b },
	} {
		t.Run(name, func(t *testing.T) {
			b, o := cosyVoiceWAVForTest(true, false)
			if out, err := finishCompletedDashScopeWAV(mutate(b, o)); err == nil || out != nil {
				t.Fatal("bad streaming WAV became successful")
			}
		})
	}
	finite, _ := cosyVoiceWAVForTest(false, true)
	for _, b := range [][]byte{finite[:len(finite)-1], append(finite, 1), append(finite[:44:44], finite[45:]...)} {
		if out, err := finishCompletedDashScopeWAV(b); err == nil || out != nil {
			t.Fatal("truncated finite WAV was repaired")
		}
	}
}

func TestCosyVoiceFiniteWAVPreservesAdmittedPCMFormatAndChunkExtension(t *testing.T) {
	for _, bits := range []uint16{8, 16, 24, 32} {
		b, _ := cosyVoiceWAVForTest(false, false)
		binary.LittleEndian.PutUint16(b[34:36], bits)
		binary.LittleEndian.PutUint16(b[32:34], bits/8)
		binary.LittleEndian.PutUint32(b[28:32], 24000*uint32(bits/8))
		out, err := finishCompletedDashScopeWAV(b)
		if err != nil || !bytes.Equal(b, out) {
			t.Fatalf("finite PCM%d changed: %v", bits, err)
		}
	}
	b, _ := cosyVoiceWAVForTest(false, false)
	extended := append(append([]byte(nil), b[:36]...), 0, 0)
	extended = append(extended, b[36:]...)
	binary.LittleEndian.PutUint32(extended[16:20], 18)
	binary.LittleEndian.PutUint32(extended[4:8], uint32(len(extended)-8))
	if out, err := finishCompletedDashScopeWAV(extended); err != nil || !bytes.Equal(out, extended) {
		t.Fatalf("valid fmt extension changed: %v", err)
	}
}

func TestFinishQwenSynthesisWAVRequiresConfirmedStopAndURL(t *testing.T) {
	streaming, offset := cosyVoiceWAVForTest(true, true)
	goodBody, _ := json.Marshal(map[string]any{
		"code":   "",
		"output": map[string]any{"finish_reason": "stop", "audio": map[string]any{"url": "https://example.com/audio.wav", "data": ""}},
	})
	out, err := finishQwenSynthesisWAV(&JSONOrBinaryBody{Bytes: goodBody}, streaming)
	if err != nil {
		t.Fatalf("confirmed streaming Qwen WAV failed: %v", err)
	}
	if _, _, _, err := inspectFiniteMonoPCMWAV(out); err != nil {
		t.Fatalf("finalized Qwen WAV invalid: %v", err)
	}
	if !bytes.Equal(out[offset+8:], streaming[offset+8:]) {
		t.Fatal("PCM bytes mutated during Qwen WAV finalization")
	}

	for name, payload := range map[string]map[string]any{
		"missing finish":     {"output": map[string]any{"audio": map[string]any{"url": "https://example.com/audio.wav"}}},
		"nonterminal finish": {"output": map[string]any{"finish_reason": "length", "audio": map[string]any{"url": "https://example.com/audio.wav"}}},
		"inline chunk data":  {"output": map[string]any{"finish_reason": "stop", "audio": map[string]any{"url": "https://example.com/audio.wav", "data": "AA=="}}},
		"provider code err":  {"code": "SynthesisFailed", "output": map[string]any{"finish_reason": "stop", "audio": map[string]any{"url": "https://example.com/audio.wav"}}},
	} {
		t.Run(name, func(t *testing.T) {
			raw, _ := json.Marshal(payload)
			if got, err := finishQwenSynthesisWAV(&JSONOrBinaryBody{Bytes: raw}, streaming); err == nil || got != nil {
				t.Fatalf("unconfirmed Qwen synthesis WAV admitted: %v", err)
			}
		})
	}
}

func streamingWAVForTest(channels, bits uint16, rate uint32, pcmBytes int, extraBeforeData bool, riffSentinel, dataSentinel bool) ([]byte, int) {
	chunk := func(id string, data []byte) []byte {
		b := make([]byte, 8+len(data)+len(data)%2)
		copy(b, id)
		binary.LittleEndian.PutUint32(b[4:8], uint32(len(data)))
		copy(b[8:], data)
		return b
	}
	align := channels * (bits / 8)
	fmtPCM := make([]byte, 16)
	binary.LittleEndian.PutUint16(fmtPCM[0:2], 1)
	binary.LittleEndian.PutUint16(fmtPCM[2:4], channels)
	binary.LittleEndian.PutUint32(fmtPCM[4:8], rate)
	binary.LittleEndian.PutUint32(fmtPCM[8:12], rate*uint32(align))
	binary.LittleEndian.PutUint16(fmtPCM[12:14], align)
	binary.LittleEndian.PutUint16(fmtPCM[14:16], bits)

	b := append([]byte("RIFF\x00\x00\x00\x00WAVE"), chunk("fmt ", fmtPCM)...)
	if extraBeforeData {
		b = append(b, chunk("JUNK", []byte{1, 2, 3})...)
	}
	dataOffset := len(b)
	pcm := make([]byte, pcmBytes)
	for i := range pcm {
		pcm[i] = byte(i*13 + 5)
	}
	b = append(b, 'd', 'a', 't', 'a', 0, 0, 0, 0)
	b = append(b, pcm...)
	binary.LittleEndian.PutUint32(b[dataOffset+4:dataOffset+8], uint32(pcmBytes))
	binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-8))
	if riffSentinel {
		binary.LittleEndian.PutUint32(b[4:8], wavUnknownChunkSize)
	}
	if dataSentinel {
		binary.LittleEndian.PutUint32(b[dataOffset+4:dataOffset+8], wavUnknownChunkSize)
	}
	return b, dataOffset
}

func TestNormalizeFiniteStreamingWAVValidCases(t *testing.T) {
	cases := []struct {
		name            string
		channels        uint16
		bits            uint16
		rate            uint32
		pcmBytes        int
		extraBeforeData bool
		riffSentinel    bool
		dataSentinel    bool
	}{
		{"openai_both_sentinels_mono_24k", 1, 16, 24000, 4800, false, true, true},
		{"openai_both_sentinels_with_junk_prefix", 1, 16, 24000, 4800, true, true, true},
		{"stereo_48k_both_sentinels", 2, 16, 48000, 9600, false, true, true},
		{"riff_sentinel_only", 1, 16, 24000, 4800, false, true, false},
		{"data_sentinel_only", 1, 16, 24000, 4800, false, false, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			input, dataOffset := streamingWAVForTest(tc.channels, tc.bits, tc.rate, tc.pcmBytes, tc.extraBeforeData, tc.riffSentinel, tc.dataSentinel)
			original := append([]byte(nil), input...)

			normalized, ok := normalizeFiniteStreamingWAV(input)
			if !ok || normalized == nil {
				t.Fatalf("expected streaming WAV normalization to succeed")
			}
			if !bytes.Equal(input, original) {
				t.Fatal("input slice was mutated")
			}
			if got := binary.LittleEndian.Uint32(normalized[4:8]); int(got)+8 != len(normalized) {
				t.Fatalf("patched riff_size=%d want=%d", got, len(normalized)-8)
			}
			if got := binary.LittleEndian.Uint32(normalized[dataOffset+4 : dataOffset+8]); int(got) != tc.pcmBytes {
				t.Fatalf("patched data_size=%d want=%d", got, tc.pcmBytes)
			}
			if !bytes.Equal(normalized[dataOffset+8:], input[dataOffset+8:]) {
				t.Fatal("PCM payload altered during normalization")
			}
			rate, dataSize, align, ch, err := inspectFiniteWAVEncoding(normalized, 1)
			if err != nil {
				t.Fatalf("normalized WAV failed inspectFiniteWAVEncoding: %v", err)
			}
			if rate != tc.rate || dataSize != tc.pcmBytes || align != tc.channels*(tc.bits/8) || ch != tc.channels {
				t.Fatalf("unexpected inspected WAV params: rate=%d dataSize=%d align=%d ch=%d", rate, dataSize, align, ch)
			}
		})
	}

	// Already finite WAVs must return (nil, false) without reallocation/normalization.
	finite, _ := streamingWAVForTest(1, 16, 24000, 4800, false, false, false)
	if out, ok := normalizeFiniteStreamingWAV(finite); ok || out != nil {
		t.Fatalf("already-finite WAV must not report normalized: ok=%v outLen=%d", ok, len(out))
	}
}

func TestNormalizeFiniteStreamingWAVRejectsMalformedContainers(t *testing.T) {
	makeInvalid := func(name string, fn func() []byte) {
		t.Run(name, func(t *testing.T) {
			in := fn()
			orig := append([]byte(nil), in...)
			if out, ok := normalizeFiniteStreamingWAV(in); ok || out != nil {
				t.Fatalf("malformed streaming WAV %q was normalized (len=%d)", name, len(out))
			}
			if !bytes.Equal(in, orig) {
				t.Fatalf("input mutated on rejection for %q", name)
			}
		})
	}

	makeInvalid("empty", func() []byte { return nil })
	makeInvalid("truncated_header", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, true)
		return b[:35]
	})
	makeInvalid("wrong_magic", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, true)
		copy(b[:4], "OggS")
		return b
	})
	makeInvalid("zero_data_payload", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 0, false, true, true)
		return b
	})
	makeInvalid("misaligned_mono_16bit", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 101, false, true, true)
		return b
	})
	makeInvalid("misaligned_stereo_16bit", func() []byte {
		b, _ := streamingWAVForTest(2, 16, 48000, 102, false, true, true)
		return b
	})
	makeInvalid("ambiguous_odd_8bit_stream_padding", func() []byte {
		b, _ := streamingWAVForTest(1, 8, 24000, 101, false, true, true)
		return b
	})
	makeInvalid("mismatched_non_sentinel_riff_size", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, false, true)
		binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-20))
		return b
	})
	makeInvalid("riff_sentinel_with_trailing_garbage_after_finite_data", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, false)
		return append(b, 0xde, 0xad, 0xbe, 0xef)
	})
	makeInvalid("riff_sentinel_with_trailing_chunk_after_finite_data", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, false)
		return append(b, 'L', 'I', 'S', 'T', 4, 0, 0, 0, 'I', 'N', 'F', 'O')
	})
	makeInvalid("data_before_fmt", func() []byte {
		b := []byte("RIFF\xff\xff\xff\xffWAVEdata\xff\xff\xff\xff")
		b = append(b, make([]byte, 64)...)
		return b
	})
	makeInvalid("unsupported_float_encoding", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, true)
		binary.LittleEndian.PutUint16(b[20:22], 3)
		return b
	})
	makeInvalid("bad_byte_rate", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, true)
		binary.LittleEndian.PutUint32(b[28:32], 12345)
		return b
	})
	makeInvalid("unknown_non_data_chunk_size", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, true, true, true)
		// JUNK chunk starts at offset 36 (12 + 24)
		binary.LittleEndian.PutUint32(b[40:44], wavUnknownChunkSize)
		return b
	})
	makeInvalid("truncated_finite_data_with_riff_sentinel", func() []byte {
		b, _ := streamingWAVForTest(1, 16, 24000, 4800, false, true, false)
		return b[:len(b)-10]
	})
}
