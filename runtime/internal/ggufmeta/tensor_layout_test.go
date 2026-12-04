package ggufmeta

import (
	"bytes"
	"strings"
	"testing"
)

func buildInspectModelFixture(t *testing.T, alignment uint32, tensorBytes uint64, headerSlack []byte, trailing []byte) []byte {
	t.Helper()
	if tensorBytes == 0 || tensorBytes%4 != 0 {
		t.Fatalf("tensorBytes must be positive multiple of 4, got %d", tensorBytes)
	}
	effAlign := uint64(32)
	kvCount := uint64(1)
	if alignment != 0 {
		effAlign = uint64(alignment)
		kvCount = 2
	}
	var buf bytes.Buffer
	buf.WriteString(magicHeader)
	mustBinaryWrite(t, &buf, uint32(3))
	mustBinaryWrite(t, &buf, uint64(1))
	mustBinaryWrite(t, &buf, kvCount)
	writeTestString(t, &buf, "general.architecture")
	mustBinaryWrite(t, &buf, uint32(ValueTypeString))
	writeTestString(t, &buf, "gemma4")
	if alignment != 0 {
		writeTestString(t, &buf, "general.alignment")
		mustBinaryWrite(t, &buf, uint32(ValueTypeUint32))
		mustBinaryWrite(t, &buf, alignment)
	}
	writeTestString(t, &buf, "token_embd.weight")
	mustBinaryWrite(t, &buf, uint32(1))
	mustBinaryWrite(t, &buf, tensorBytes/4) // F32 elements
	mustBinaryWrite(t, &buf, uint32(0))     // GGML_TYPE_F32
	mustBinaryWrite(t, &buf, uint64(0))     // offset 0

	headerEnd := uint64(buf.Len())
	dataStart := (headerEnd + effAlign - 1) &^ (effAlign - 1)
	slackLen := int(dataStart - headerEnd)
	slack := make([]byte, slackLen)
	copy(slack, headerSlack)
	buf.Write(slack)
	buf.Write(bytes.Repeat([]byte{0x11}, int(tensorBytes)))
	buf.Write(trailing)
	return buf.Bytes()
}

func TestInspectModelEnforcesAlignmentSlackAndTailBounds(t *testing.T) {
	inspectFixture := func(raw []byte) (Summary, int64, error) {
		source := bytes.NewReader(raw)
		return InspectModel(source, source, int64(len(raw)))
	}

	t.Run("accepts exact aligned default gguf", func(t *testing.T) {
		raw := buildInspectModelFixture(t, 0, 64, nil, nil)
		summary, end, err := inspectFixture(raw)
		if err != nil {
			t.Fatalf("InspectModel exact: %v", err)
		}
		if summary.TensorCount != 1 || end != int64(len(raw)) {
			t.Fatalf("summary/end = %+v / %d, want 1 / %d", summary, end, len(raw))
		}
	})

	t.Run("accepts 4KiB page-aligned zero tail padding", func(t *testing.T) {
		base := buildInspectModelFixture(t, 0, 64, nil, nil)
		pageEnd := (len(base) + 4095) &^ 4095
		padded := append(bytes.Clone(base), make([]byte, pageEnd-len(base))...)
		if _, end, err := inspectFixture(padded); err != nil {
			t.Fatalf("InspectModel 4KiB zero-padded: %v", err)
		} else if end != int64(len(base)) {
			t.Fatalf("end = %d, want %d", end, len(base))
		}
	})

	t.Run("requires the last tensor byte on the full source", func(t *testing.T) {
		raw := buildInspectModelFixture(t, 0, 64, nil, nil)
		_, _, err := InspectModel(bytes.NewReader(raw), bytes.NewReader(raw[:len(raw)-1]), int64(len(raw)))
		if err == nil {
			t.Fatal("accepted a tensor whose last byte could not be read")
		}
	})

	t.Run("accepts max alignment 65536 with zero header slack and alignment tail", func(t *testing.T) {
		base := buildInspectModelFixture(t, 65536, 64, nil, nil)
		alignedEnd := (len(base) + 65535) &^ 65535
		padded := append(bytes.Clone(base), make([]byte, alignedEnd-len(base))...)
		if _, _, err := inspectFixture(padded); err != nil {
			t.Fatalf("InspectModel alignment=65536: %v", err)
		}
	})

	t.Run("rejects alignment above 65536", func(t *testing.T) {
		raw := buildInspectModelFixture(t, 131072, 64, nil, nil)
		_, _, err := inspectFixture(raw)
		if err == nil || !strings.Contains(err.Error(), "alignment") {
			t.Fatalf("alignment=131072 err = %v, want alignment error", err)
		}
	})

	t.Run("accepts benign non-zero header alignment slack", func(t *testing.T) {
		raw := buildInspectModelFixture(t, 4096, 64, []byte{0x00, 0x4d, 0x5a}, nil)
		summary, end, err := inspectFixture(raw)
		if err != nil {
			t.Fatalf("benign non-zero header slack rejected: %v", err)
		}
		if summary.TensorCount != 1 || end != int64(len(raw)) {
			t.Fatalf("summary/end = %+v / %d, want 1 / %d", summary, end, len(raw))
		}
	})

	t.Run("rejects oversized trailing bytes past 4KiB alignment", func(t *testing.T) {
		base := buildInspectModelFixture(t, 0, 64, nil, nil)
		pageEnd := (len(base) + 4095) &^ 4095
		oversized := append(bytes.Clone(base), make([]byte, (pageEnd-len(base))+1)...)
		_, _, err := inspectFixture(oversized)
		if err == nil || !strings.Contains(err.Error(), "trailing data") {
			t.Fatalf("oversized tail err = %v, want trailing data error", err)
		}
	})

	t.Run("accepts benign non-zero byte inside 4KiB tail padding", func(t *testing.T) {
		base := buildInspectModelFixture(t, 0, 64, nil, nil)
		pageEnd := (len(base) + 4095) &^ 4095
		tail := make([]byte, pageEnd-len(base))
		tail[len(tail)-1] = 0x7f
		padded := append(bytes.Clone(base), tail...)
		if _, end, err := inspectFixture(padded); err != nil {
			t.Fatalf("benign non-zero tail padding rejected: %v", err)
		} else if end != int64(len(base)) {
			t.Fatalf("end = %d, want %d", end, len(base))
		}
	})
}
