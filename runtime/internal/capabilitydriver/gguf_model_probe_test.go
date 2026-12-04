package capabilitydriver

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
)

// This test harness follows the actual owner dispatch: structured Drivers use
// their reader, all other Drivers keep the still-supported bounded prefix API.
func readDriverProbeForTest(driver Driver, input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if structured, ok := driver.(ModelAssetStructuredProbeDriver); ok {
		return structured.ProbeModelAsset(input, source, size)
	}
	limit := int64(MaxAssetFormatProbeBytes)
	if scoped, ok := driver.(ModelAssetFormatProbeDriver); ok {
		limit = scoped.ModelAssetFormatProbeBytes(input)
	}
	return io.ReadAll(io.NewSectionReader(source, 0, min(size, limit)))
}

func projectLlamaBindingForTest(driver Driver, input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	raw := input.Entry.FormatProbe
	probe, err := readDriverProbeForTest(driver, ModelAssetFormatProbeInput{
		RecipeID: input.RecipeID, RequirementID: input.Requirement.GetRequirementId(), RelativePath: input.Entry.RelativePath, Entry: true,
	}, bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	input.Entry.FormatProbe = probe
	return driver.ProjectModelAssetBinding(input)
}

func appendGGUFProbeString(data []byte, value string) []byte {
	data = binary.LittleEndian.AppendUint64(data, uint64(len(value)))
	return append(data, value...)
}

func demandGGUFFixture(embedding, late bool) ([]byte, int) {
	architecture := "gemma4"
	if embedding {
		architecture = "bert"
	}
	entries := uint64(3)
	if embedding {
		entries = 4
	}
	if late {
		entries++
	}
	data := append([]byte(nil), "GGUF"...)
	data = binary.LittleEndian.AppendUint32(data, 3)
	data = binary.LittleEndian.AppendUint64(data, 1)
	data = binary.LittleEndian.AppendUint64(data, entries)
	stringEntry := func(key, value string) {
		data = appendGGUFProbeString(data, key)
		data = binary.LittleEndian.AppendUint32(data, uint32(ggufmeta.ValueTypeString))
		data = appendGGUFProbeString(data, value)
	}
	integerEntry := func(key string, value uint32) {
		data = appendGGUFProbeString(data, key)
		data = binary.LittleEndian.AppendUint32(data, uint32(ggufmeta.ValueTypeUint32))
		data = binary.LittleEndian.AppendUint32(data, value)
	}
	stringEntry("general.architecture", architecture)
	integerEntry(architecture+".context_length", 8192)
	if late {
		data = appendGGUFProbeString(data, "tokenizer.ggml.tokens")
		data = binary.LittleEndian.AppendUint32(data, uint32(ggufmeta.ValueTypeArray))
		data = binary.LittleEndian.AppendUint32(data, uint32(ggufmeta.ValueTypeString))
		data = binary.LittleEndian.AppendUint64(data, 65536)
		for i := 0; i < 65536; i++ {
			data = appendGGUFProbeString(data, "sixteen-byteword!")
		}
	}
	if embedding {
		integerEntry("bert.embedding_length", 768)
		integerEntry("bert.pooling_type", 1)
	} else {
		stringEntry("tokenizer.chat_template", "{{ messages }}")
	}
	metadataEnd := len(data)
	data = appendGGUFProbeString(data, "token_embd.weight")
	data = binary.LittleEndian.AppendUint32(data, 1)
	data = binary.LittleEndian.AppendUint64(data, 5<<20)
	data = binary.LittleEndian.AppendUint32(data, 0)
	data = binary.LittleEndian.AppendUint64(data, 0)
	padding := (32 - len(data)%32) % 32
	return append(data, make([]byte, padding+(20<<20))...), metadataEnd
}

func demandBindingInput(embedding bool, size int, probe []byte) (Driver, ModelAssetBindingInput) {
	var driver Driver = LlamaTextDriver{}
	recipe, slot := LlamaGenericGGUFRecipeID, MainGGUFRequirementID
	if embedding {
		driver, recipe, slot = LlamaEmbedDriver{}, LlamaEmbedGGUFRecipeID, EmbeddingGGUFRequirementID
	}
	return driver, ModelAssetBindingInput{
		RecipeID: recipe, Requirement: &runtimev1.LocalCapabilityRequirement{RequirementId: slot},
		Binding: &runtimev1.ModelAssetExactBinding{RequirementId: slot, ModelAssetId: "fixture", VerifiedContentId: "sha256:" + strings.Repeat("a", 64), EntrySha256: strings.Repeat("b", 64)},
		Entry:   ModelAssetFileFact{RelativePath: "model.gguf", SizeBytes: int64(size), FormatProbe: probe},
	}
}

func TestLlamaGGUFProbeReadsOnlyNecessaryBytes(t *testing.T) {
	for _, embedding := range []bool{false, true} {
		for _, late := range []bool{false, true} {
			data, metadataEnd := demandGGUFFixture(embedding, late)
			driver, input := demandBindingInput(embedding, len(data), nil)
			reader := &countedONNXReader{source: bytes.NewReader(data)}
			probe, err := readDriverProbeForTest(driver, ModelAssetFormatProbeInput{RecipeID: input.RecipeID, RequirementID: input.Requirement.GetRequirementId(), RelativePath: input.Entry.RelativePath, Entry: true}, reader, int64(len(data)))
			if err != nil {
				t.Fatal(err)
			}
			input.Entry.FormatProbe = probe
			projection, reason := driver.ProjectModelAssetBinding(input)
			if reason != success || projection.ModelContextWindowTokens != 8192 || (embedding && projection.EmbeddingDimension != 768) || (!embedding && projection.TemplateIdentity == "") {
				t.Fatalf("embedding=%v late=%v lost facts: %+v / %v", embedding, late, projection, reason)
			}
			if reader.readBytes > int64(metadataEnd)+(128<<10) {
				t.Fatalf("embedding=%v late=%v read=%d metadataEnd=%d ops=%d", embedding, late, reader.readBytes, metadataEnd, reader.reads)
			}
		}
	}
}

func TestLlamaGGUFProbeRejectsTruncatedMetadataAndPhysicalShortSource(t *testing.T) {
	raw := boundedLLMGGUFProbeWithTruncatedTokenizer(t, "gemma4", 8192)
	driver := LlamaTextDriver{}
	input := ModelAssetFormatProbeInput{RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID, RelativePath: "model.gguf", Entry: true}
	// Under llama.cpp/text-generate/v3, incomplete KV headers fail closed
	// rather than guessing pooling_type or tool_use template absence.
	if _, err := driver.ProbeModelAsset(input, bytes.NewReader(raw), int64(len(raw))); err == nil {
		t.Fatal("truncated KV header was accepted")
	}
	if _, err := driver.ProbeModelAsset(input, bytes.NewReader(raw), MaxDriverAssetFormatProbeBytes); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("physical truncation hidden as optional metadata: %v", err)
	}
	reader, err := newGGUFProbeReader(bytes.NewReader(raw), MaxDriverAssetFormatProbeBytes, MaxDriverAssetFormatProbeBytes)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reader.Seek(int64(len(raw))+1, io.SeekStart); err == nil {
		t.Fatal("forward skip accepted an absent byte")
	}
	if reader.position != 0 {
		t.Fatal("failed forward skip changed position")
	}
}

func TestLlamaGGUFProbeKeepsOriginalScanLimitAndCancellation(t *testing.T) {
	var raw bytes.Buffer
	raw.WriteString("GGUF")
	mustWriteLlamaProbeValue(t, &raw, uint32(3))
	mustWriteLlamaProbeValue(t, &raw, uint64(1))
	mustWriteLlamaProbeValue(t, &raw, uint64(4))
	writeLlamaProbeString(t, &raw, "general.architecture")
	mustWriteLlamaProbeValue(t, &raw, uint32(ggufmeta.ValueTypeString))
	writeLlamaProbeString(t, &raw, "gemma4")
	writeLlamaProbeString(t, &raw, "gemma4.context_length")
	mustWriteLlamaProbeValue(t, &raw, uint32(ggufmeta.ValueTypeUint32))
	mustWriteLlamaProbeValue(t, &raw, uint32(8192))
	writeLlamaProbeString(t, &raw, "ignored.padding")
	mustWriteLlamaProbeValue(t, &raw, uint32(ggufmeta.ValueTypeArray))
	mustWriteLlamaProbeValue(t, &raw, uint32(ggufmeta.ValueTypeUint8))
	mustWriteLlamaProbeValue(t, &raw, uint64(MaxDriverAssetFormatProbeBytes))
	raw.Write(make([]byte, MaxDriverAssetFormatProbeBytes))
	writeLlamaProbeString(t, &raw, "tokenizer.chat_template")
	mustWriteLlamaProbeValue(t, &raw, uint32(ggufmeta.ValueTypeString))
	writeLlamaProbeString(t, &raw, "must remain outside the admitted scan")
	writeLlamaProbeTensor(t, &raw, "token_embd.weight", 0, 4)
	writeLlamaProbePayload(&raw, 16)
	input := ModelAssetFormatProbeInput{RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID, RelativePath: "model.gguf", Entry: true}
	// A valid large-vocab GGUF (> 16 MiB KV, within 64 MiB structured bound)
	// must parse completely with a bounded 64 KiB rolling window.
	if probe, err := (LlamaTextDriver{}).ProbeModelAsset(input, bytes.NewReader(raw.Bytes()), int64(raw.Len())); err != nil {
		t.Fatalf("large-vocab GGUF (>16 MiB, <=64 MiB) was rejected: %v", err)
	} else if decoded, err := decodeLlamaGGUFProbeBytes(probe); err != nil || decoded.TemplateIdentity == "" {
		t.Fatalf("large-vocab GGUF lost late chat_template: %+v / %v", decoded, err)
	}
	// A GGUF whose KV exceeds the 64 MiB structured walk bound fails closed with
	// ErrGGUFMetadataBudgetExceeded (distinct from physical truncation/corruption).
	var oversized bytes.Buffer
	oversized.WriteString("GGUF")
	mustWriteLlamaProbeValue(t, &oversized, uint32(3))
	mustWriteLlamaProbeValue(t, &oversized, uint64(1))
	mustWriteLlamaProbeValue(t, &oversized, uint64(3))
	writeLlamaProbeString(t, &oversized, "general.architecture")
	mustWriteLlamaProbeValue(t, &oversized, uint32(ggufmeta.ValueTypeString))
	writeLlamaProbeString(t, &oversized, "gemma4")
	writeLlamaProbeString(t, &oversized, "gemma4.context_length")
	mustWriteLlamaProbeValue(t, &oversized, uint32(ggufmeta.ValueTypeUint32))
	mustWriteLlamaProbeValue(t, &oversized, uint32(8192))
	writeLlamaProbeString(t, &oversized, "ignored.padding")
	mustWriteLlamaProbeValue(t, &oversized, uint32(ggufmeta.ValueTypeArray))
	mustWriteLlamaProbeValue(t, &oversized, uint32(ggufmeta.ValueTypeUint8))
	mustWriteLlamaProbeValue(t, &oversized, uint64(maxStructuredGGUFMetadataBytes))
	oversized.Write(make([]byte, maxStructuredGGUFMetadataBytes))
	if _, err := (LlamaTextDriver{}).ProbeModelAsset(input, bytes.NewReader(oversized.Bytes()), int64(oversized.Len())); !errors.Is(err, ErrGGUFMetadataBudgetExceeded) {
		t.Fatalf("oversized KV section = %v, want ErrGGUFMetadataBudgetExceeded", err)
	}
	// Legacy/community mmproj files carrying general.type = "model" must be admitted.
	var legacyMMProj bytes.Buffer
	legacyMMProj.WriteString("GGUF")
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint32(3))
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint64(1))
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint64(4))
	writeLlamaProbeString(t, &legacyMMProj, "general.type")
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint32(ggufmeta.ValueTypeString))
	writeLlamaProbeString(t, &legacyMMProj, "model")
	writeLlamaProbeString(t, &legacyMMProj, "general.architecture")
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint32(ggufmeta.ValueTypeString))
	writeLlamaProbeString(t, &legacyMMProj, "clip")
	writeLlamaProbeString(t, &legacyMMProj, "clip.vision.projector_type")
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint32(ggufmeta.ValueTypeString))
	writeLlamaProbeString(t, &legacyMMProj, "gemma4v")
	writeLlamaProbeString(t, &legacyMMProj, "clip.vision.projection_dim")
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint32(ggufmeta.ValueTypeUint32))
	mustWriteLlamaProbeValue(t, &legacyMMProj, uint32(1536))
	writeLlamaProbeTensor(t, &legacyMMProj, "mm.input_projection.weight", 0, 4)
	writeLlamaProbePayload(&legacyMMProj, 16)
	mmprojInput := ModelAssetFormatProbeInput{RecipeID: LlamaGenericGGUFRecipeID, RequirementID: CompanionMMProjRequirementID, RelativePath: "mmproj.gguf", Entry: true}
	if _, err := (LlamaTextDriver{}).ProbeModelAsset(mmprojInput, bytes.NewReader(legacyMMProj.Bytes()), int64(legacyMMProj.Len())); err != nil {
		t.Fatalf("mmproj with general.type=model was rejected: %v", err)
	}
	data, _ := demandGGUFFixture(false, true)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	source := &countedONNXReader{source: bytes.NewReader(data), ctx: ctx}
	source.afterRead = func() {
		if source.reads == 2 {
			cancel()
		}
	}
	if _, err := (LlamaTextDriver{}).ProbeModelAsset(input, source, int64(len(data))); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled late metadata became base facts: %v", err)
	}
}

func TestLlamaGGUFBindingAcceptsOnlyItsStructuredContract(t *testing.T) {
	data, _ := demandGGUFFixture(false, false)
	driver, input := demandBindingInput(false, len(data), data[:1024])
	if _, reason := driver.ProjectModelAssetBinding(input); reason == success {
		t.Fatal("legacy raw prefix accepted by structured Driver")
	}
	probe, err := driver.(ModelAssetStructuredProbeDriver).ProbeModelAsset(ModelAssetFormatProbeInput{RecipeID: input.RecipeID, RequirementID: input.Requirement.GetRequirementId(), RelativePath: input.Entry.RelativePath, Entry: true}, bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	input.Entry.FormatProbe = probe
	if _, reason := driver.ProjectModelAssetBinding(input); reason != success {
		t.Fatal(reason)
	}
	input.RecipeID = LlamaGemma412BRecipeID
	if _, reason := driver.ProjectModelAssetBinding(input); reason == success {
		t.Fatal("generic GGUF facts reused for unified recipe without re-probing")
	}
	input.RecipeID = LlamaGenericGGUFRecipeID
	input.Binding.EntrySha256 = ""
	if _, reason := driver.ProjectModelAssetBinding(input); reason == success {
		t.Fatal("structured metadata replaced exact binding verification")
	}
}

type sparseGGUFReaderAt struct {
	prefix     []byte
	totalSize  int64
	tailOffset int64
	tail       []byte
}

func (s *sparseGGUFReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 || off >= s.totalSize {
		return 0, io.EOF
	}
	n := len(p)
	if off+int64(n) > s.totalSize {
		n = int(s.totalSize - off)
	}
	for i := 0; i < n; i++ {
		pos := off + int64(i)
		switch {
		case pos < int64(len(s.prefix)):
			p[i] = s.prefix[pos]
		case pos >= s.tailOffset && pos < s.tailOffset+int64(len(s.tail)):
			p[i] = s.tail[pos-s.tailOffset]
		default:
			p[i] = 0
		}
	}
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

func TestLlamaGGUFProbeEnforcesAlignmentSlackAndTailBounds(t *testing.T) {
	driver := LlamaTextDriver{}
	input := ModelAssetFormatProbeInput{RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID, RelativePath: "model.gguf", Entry: true}

	buildWithAlignment := func(alignment uint32, tensorElems uint64, slackByte byte) ([]byte, int64) {
		var out bytes.Buffer
		out.WriteString("GGUF")
		mustWriteLlamaProbeValue(t, &out, uint32(3))
		mustWriteLlamaProbeValue(t, &out, uint64(1))
		kvCount := uint64(2)
		if alignment != 0 {
			kvCount = 3
		}
		mustWriteLlamaProbeValue(t, &out, kvCount)
		writeKVStr := func(k, v string) {
			writeLlamaProbeString(t, &out, k)
			mustWriteLlamaProbeValue(t, &out, uint32(ggufmeta.ValueTypeString))
			writeLlamaProbeString(t, &out, v)
		}
		writeKVU32 := func(k string, v uint32) {
			writeLlamaProbeString(t, &out, k)
			mustWriteLlamaProbeValue(t, &out, uint32(ggufmeta.ValueTypeUint32))
			mustWriteLlamaProbeValue(t, &out, v)
		}
		writeKVStr("general.architecture", "gemma4")
		writeKVU32("gemma4.context_length", 8192)
		effAlign := uint64(32)
		if alignment != 0 {
			effAlign = uint64(alignment)
			writeKVU32("general.alignment", alignment)
		}
		writeLlamaProbeTensor(t, &out, "token_embd.weight", 0, tensorElems)
		headerEnd := uint64(out.Len())
		dataStart := (headerEnd + effAlign - 1) &^ (effAlign - 1)
		slack := make([]byte, dataStart-headerEnd)
		if slackByte != 0 && len(slack) > 0 {
			slack[len(slack)-1] = slackByte
		}
		out.Write(slack)
		return out.Bytes(), int64(dataStart + tensorElems*4)
	}

	t.Run("rejects alignment 131072", func(t *testing.T) {
		prefix, end := buildWithAlignment(131072, 4, 0)
		src := &sparseGGUFReaderAt{prefix: prefix, totalSize: end}
		if _, err := driver.ProbeModelAsset(input, src, end); err == nil {
			t.Fatal("alignment=131072 was admitted")
		}
	})

	t.Run("accepts benign non-zero header alignment slack", func(t *testing.T) {
		prefix, end := buildWithAlignment(4096, 4, 0x5a)
		src := &sparseGGUFReaderAt{prefix: prefix, totalSize: end}
		if _, err := driver.ProbeModelAsset(input, src, end); err != nil {
			t.Fatalf("benign non-zero header slack rejected: %v", err)
		}
	})

	t.Run("rejects oversized tail past 4KiB boundary", func(t *testing.T) {
		prefix, end := buildWithAlignment(0, 4, 0)
		pageEnd := (end + 4095) &^ 4095
		src := &sparseGGUFReaderAt{prefix: prefix, totalSize: pageEnd + 1}
		if _, err := driver.ProbeModelAsset(input, src, pageEnd+1); err == nil {
			t.Fatal("oversized tail was admitted")
		}
	})

	t.Run("accepts benign non-zero byte inside 4KiB tail padding beyond 64MiB metadata window", func(t *testing.T) {
		// >64 MiB model verifies tensor-end boundary reads outside ggufProbeReader's 64 MiB window
		// while accepting benign non-zero alignment padding bytes within the 4 KiB tail.
		prefix, end := buildWithAlignment(0, 20<<20, 0) // 80 MiB tensor
		pageEnd := (end + 4095) &^ 4095
		clean := &sparseGGUFReaderAt{prefix: prefix, totalSize: pageEnd}
		if _, err := driver.ProbeModelAsset(input, clean, pageEnd); err != nil {
			t.Fatalf("clean 80MiB 4KiB-zero-padded GGUF rejected: %v", err)
		}
		nonZeroTail := &sparseGGUFReaderAt{
			prefix: prefix, totalSize: pageEnd,
			tailOffset: pageEnd - 1, tail: []byte{0x4d},
		}
		if _, err := driver.ProbeModelAsset(input, nonZeroTail, pageEnd); err != nil {
			t.Fatalf("benign non-zero byte in 4KiB tail past 64MiB window rejected: %v", err)
		}
	})
}

func BenchmarkLlamaGGUFProjectionReader(b *testing.B) {
	for _, tc := range []struct {
		name            string
		embedding, late bool
	}{{"gemma-early", false, false}, {"gemma-late-template", false, true}, {"embedding-complete", true, true}} {
		b.Run(tc.name, func(b *testing.B) {
			data, _ := demandGGUFFixture(tc.embedding, tc.late)
			name := filepath.Join(b.TempDir(), "metadata.gguf")
			if err := os.WriteFile(name, data, 0600); err != nil {
				b.Fatal(err)
			}
			file, err := os.Open(name)
			if err != nil {
				b.Fatal(err)
			}
			defer func() { _ = file.Close() }()
			reader := &countedONNXReader{source: file}
			driver, input := demandBindingInput(tc.embedding, len(data), nil)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				probe, err := readDriverProbeForTest(driver, ModelAssetFormatProbeInput{RecipeID: input.RecipeID, RequirementID: input.Requirement.GetRequirementId(), RelativePath: input.Entry.RelativePath, Entry: true}, reader, int64(len(data)))
				if err != nil {
					b.Fatal(err)
				}
				input.Entry.FormatProbe = probe
				projection, reason := driver.ProjectModelAssetBinding(input)
				if reason != success || projection.ModelContextWindowTokens != 8192 {
					b.Fatalf("projection: %+v / %v", projection, reason)
				}
			}
			b.ReportMetric(float64(reader.reads)/float64(b.N), "read-at-ops/op")
			b.ReportMetric(float64(reader.readBytes)/float64(b.N), "read-at-bytes/op")
		})
	}
}
