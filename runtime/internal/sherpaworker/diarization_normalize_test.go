package sherpaworker

import (
	"math"
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/encoding/protowire"
)

func pyannoteTestMetadata() PyannoteMetadata {
	return PyannoteMetadata{
		ModelType:           "pyannote-segmentation-3.0",
		Version:             "1",
		SampleRate:          16000,
		WindowSize:          160000,
		ReceptiveFieldSize:  991,
		ReceptiveFieldShift: 270,
	}
}

func TestNormalizeIntervalsPaddedSupportAndOmission(t *testing.T) {
	meta := pyannoteTestMetadata()
	// 5.0 seconds = 80000 samples (<= 160000 window -> 1 chunk padded to 10.0s + 991*0.5/16000 = 10.03096875s)
	raw := []RawSegment{
		{Start: 0.5, End: 2.0, Speaker: 0},
		{Start: 2.5, End: 5.5, Speaker: 1}, // crosses source duration 5.0s inside padded window -> clamped to 5.0s
		{Start: 6.0, End: 8.5, Speaker: 0}, // purely inside padding -> omitted
	}
	out, err := NormalizeIntervals(raw, 80000, meta)
	if err != nil {
		t.Fatalf("NormalizeIntervals failed: %v", err)
	}
	if out.Status != "diarized" || out.DurationSeconds != 5.0 {
		t.Fatalf("unexpected header: %+v", out)
	}
	if len(out.Intervals) != 2 {
		t.Fatalf("got %d intervals, want 2: %+v", len(out.Intervals), out.Intervals)
	}
	if out.Intervals[0].SpeakerID != "speaker_0" || out.Intervals[0].StartSeconds != 0.5 || out.Intervals[0].EndSeconds != 2.0 {
		t.Fatalf("interval[0] = %+v", out.Intervals[0])
	}
	if out.Intervals[1].SpeakerID != "speaker_1" || out.Intervals[1].StartSeconds != 2.5 || out.Intervals[1].EndSeconds != 5.0 {
		t.Fatalf("interval[1] = %+v", out.Intervals[1])
	}
}

func TestNormalizeIntervalsPaddingOnlyReturnsNoSpeakers(t *testing.T) {
	meta := pyannoteTestMetadata()
	raw := []RawSegment{{Start: 5.0, End: 9.0, Speaker: 0}}
	out, err := NormalizeIntervals(raw, 80000, meta)
	if err != nil {
		t.Fatalf("NormalizeIntervals failed: %v", err)
	}
	if out.Status != "no_speakers" || len(out.Intervals) != 0 {
		t.Fatalf("expected no_speakers with empty intervals, got %+v", out)
	}
}

func TestNormalizeIntervalsRejectsOutOfSupportAndInvalidOrdering(t *testing.T) {
	meta := pyannoteTestMetadata()
	cases := []struct {
		name string
		raw  []RawSegment
	}{
		{"beyond_support", []RawSegment{{Start: 0.5, End: 10.5, Speaker: 0}}},
		{"non_monotone", []RawSegment{{Start: 2.0, End: 3.0, Speaker: 0}, {Start: 1.5, End: 2.5, Speaker: 1}}},
		{"zero_length", []RawSegment{{Start: 1.0, End: 1.0, Speaker: 0}}},
		{"negative_start", []RawSegment{{Start: -0.1, End: 1.0, Speaker: 0}}},
		{"nan_start", []RawSegment{{Start: math.NaN(), End: 1.0, Speaker: 0}}},
		{"negative_speaker", []RawSegment{{Start: 0.5, End: 1.0, Speaker: -1}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := NormalizeIntervals(tc.raw, 80000, meta); err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
		})
	}
}

func TestValidateDiarizationRequestShortWindowSpeakerCount(t *testing.T) {
	meta := pyannoteTestMetadata()
	// Exact boundary: frameCount == WindowSize with explicit speakerCount > 0 MUST be rejected as Unsupported.
	err := ValidateDiarizationRequest(meta.WindowSize, 2, meta)
	if err == nil || KindOf(err) != ErrorKindUnsupported {
		t.Fatalf("short-window explicit speaker count: got err=%v kind=%q, want %q", err, KindOf(err), ErrorKindUnsupported)
	}
	// Short window with speakerCount == 0 (auto) is valid.
	if err := ValidateDiarizationRequest(meta.WindowSize, 0, meta); err != nil {
		t.Fatalf("short-window auto speaker count should pass: %v", err)
	}
	// Longer than window with explicit speakerCount == 2 is valid.
	if err := ValidateDiarizationRequest(meta.WindowSize+1, 2, meta); err != nil {
		t.Fatalf("long-window explicit speaker count should pass: %v", err)
	}
	// Out-of-bounds speaker count is InputInvalid.
	if err := ValidateDiarizationRequest(meta.WindowSize+1, 33, meta); KindOf(err) != ErrorKindInputInvalid {
		t.Fatalf("speaker count 33: got err=%v kind=%q, want input_invalid", err, KindOf(err))
	}
}

func TestReadPyannoteMetadataSyntheticONNX(t *testing.T) {
	var buf []byte
	buf = protowire.AppendTag(buf, 1, protowire.VarintType)
	buf = protowire.AppendVarint(buf, 8) // ir_version
	// Skip a dummy graph field 7 with 2048 bytes of payload.
	buf = protowire.AppendTag(buf, 7, protowire.BytesType)
	buf = protowire.AppendBytes(buf, make([]byte, 2048))
	// Append metadata_props (field 14).
	for k, v := range map[string]string{
		"model_type":            "pyannote-segmentation-3.0",
		"version":               "1",
		"sample_rate":           "16000",
		"window_size":           "160000",
		"receptive_field_size":  "991",
		"receptive_field_shift": "270",
	} {
		var entry []byte
		entry = protowire.AppendTag(entry, 1, protowire.BytesType)
		entry = protowire.AppendString(entry, k)
		entry = protowire.AppendTag(entry, 2, protowire.BytesType)
		entry = protowire.AppendString(entry, v)
		buf = protowire.AppendTag(buf, 14, protowire.BytesType)
		buf = protowire.AppendBytes(buf, entry)
	}
	path := filepath.Join(t.TempDir(), "seg.onnx")
	if err := os.WriteFile(path, buf, 0o600); err != nil {
		t.Fatal(err)
	}
	meta, err := ReadPyannoteMetadata(path)
	if err != nil {
		t.Fatalf("ReadPyannoteMetadata failed: %v", err)
	}
	if meta != pyannoteTestMetadata() {
		t.Fatalf("got %+v, want %+v", meta, pyannoteTestMetadata())
	}
}
