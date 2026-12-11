package runtimeartifact

import (
	"bytes"
	"encoding/binary"
	"testing"
)

func TestUploadedMP4StreamBoxLengths(t *testing.T) {
	box := func(kind string, size uint32, rest []byte) []byte {
		b := make([]byte, 8)
		binary.BigEndian.PutUint32(b, size)
		copy(b[4:], kind)
		return append(b, rest...)
	}
	header := box("ftyp", 16, []byte("isom\x00\x00\x00\x00"))
	header = append(header, box("moov", 9, []byte{1})...)
	t.Run("parameterized MIME validates the complete stream", func(t *testing.T) {
		data := append(bytes.Clone(header), box("mdat", 1032, make([]byte, 1024))...)
		if !ValidateUploadedStream("video/mp4; codecs=avc1", bytes.NewReader(data), int64(len(data))) {
			t.Fatal("valid MP4 with a parameterized MIME type was rejected")
		}
	})
	extended := func(size uint64) []byte {
		b := make([]byte, 9)
		binary.BigEndian.PutUint64(b, size)
		return box("mdat", 1, b)
	}
	for _, tc := range []struct {
		name  string
		last  []byte
		delta int64
		ok    bool
	}{
		{"to EOF", box("mdat", 0, []byte{1}), 0, true}, {"extended", extended(17), 0, true},
		{"truncated extended", box("mdat", 1, []byte{1}), 0, false}, {"overflow", extended(^uint64(0)), 0, false},
		{"no progress", extended(4), 0, false}, {"past EOF", box("mdat", 33, []byte{1}), 0, false},
		{"truncated payload", box("mdat", 12, []byte{1}), 3, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := append(bytes.Clone(header), tc.last...)
			r := bytes.NewReader(data)
			if ValidateUploadedStream("video/mp4", r, int64(len(data))+tc.delta) != tc.ok {
				t.Fatalf("unexpected admission for %s", tc.name)
			}
			if tc.ok && r.Len() != len(data) {
				t.Fatal("validated input was not rewound")
			}
		})
	}
}
