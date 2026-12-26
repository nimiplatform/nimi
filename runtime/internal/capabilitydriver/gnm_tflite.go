package capabilitydriver

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"slices"
)

// GNM v4 runs a single, named SignatureDef on each network. Verify its
// TensorMaps against the selected subgraph, not names found in arbitrary bytes.
type gnmTensor struct {
	name  string
	kind  byte
	shape []int32
}
type gnmSignature struct {
	name            string
	side            int
	inputs, outputs []gnmTensor
}

func gnmNetwork(slot string) gnmSignature {
	const float32Tensor, uint8Tensor = 0, 3
	if slot == "glr" {
		return gnmSignature{"serving_default", 448,
			[]gnmTensor{{"image", uint8Tensor, []int32{1, 448, 448, 3}}},
			[]gnmTensor{{"landmarks_pixel", float32Tensor, []int32{1, 729, 2}}, {"landmarks_variances", float32Tensor, []int32{1, 729, 1}}},
		}
	}
	return gnmSignature{"inference_with_camera_to_image", 252,
		[]gnmTensor{{"color_image", uint8Tensor, []int32{1, 252, 252, 3}}, {"camera_to_image", float32Tensor, []int32{1, 3, 3}}},
		[]gnmTensor{{"identity.coefficients", float32Tensor, []int32{1, 253}}, {"expression.coefficients", float32Tensor, []int32{1, 383}},
			{"rotations.rotmats", float32Tensor, []int32{1, 4, 3, 3}}, {"translation.camera", float32Tensor, []int32{1, 3}}},
	}
}

func gnmMetadataMatches(slot string, raw []byte) bool {
	if slot == "mapper" {
		var m struct {
			Version   string   `json:"gnm_shape_version"`
			Variant   string   `json:"gnm_shape_variant"`
			InputDim  int      `json:"input_dimension"`
			OutputDim int      `json:"output_dimension"`
			Inputs    []string `json:"input_expression_names"`
			Outputs   []string `json:"output_expression_names"`
		}
		return json.Unmarshal(raw, &m) == nil && m.Version == "V4_0" && m.Variant == "HEAD" &&
			m.InputDim == 383 && m.OutputDim == 68 && slices.Equal(m.Inputs, gnmExpressionNames()) &&
			slices.Equal(m.Outputs, GNMOpenXRNames())
	}
	var meta struct {
		Default string `json:"default_signature"`
		ROI     struct {
			Size      struct{ Width, Height int } `json:"roi_size"`
			Crop      string                      `json:"landmark_definition_for_crop"`
			Expansion float64                     `json:"expansion_factor"`
			Padding   string                      `json:"padding_mode"`
			Full      bool                        `json:"use_full_image"`
			Clip      bool                        `json:"crop_to_image"`
		} `json:"roi_info"`
		Signatures []struct {
			Name  string   `json:"signature_name"`
			Args  []string `json:"required_arguments"`
			Tasks []struct {
				Name      string
				Landmarks struct {
					Image    string `json:"image_key"`
					Points   string `json:"coordinates_key"`
					Variance string `json:"variances_key"`
					Indices  []int  `json:"landmark_indices"`
				}
				GMR map[string]string
			}
		}
	}
	want := gnmNetwork(slot)
	if json.Unmarshal(raw, &meta) != nil || meta.ROI.Size.Width != want.side || meta.ROI.Size.Height != want.side ||
		meta.ROI.Full || meta.ROI.Clip || meta.ROI.Expansion != 0.2 {
		return false
	}
	matched := false
	for _, s := range meta.Signatures {
		if s.Name != want.name {
			continue
		}
		if matched || len(s.Tasks) != 1 || len(s.Args) != len(want.inputs) {
			return false
		}
		for _, arg := range want.inputs {
			if !slices.Contains(s.Args, arg.name) {
				return false
			}
		}
		task := s.Tasks[0]
		if slot == "glr" {
			lm := task.Landmarks
			if meta.Default != s.Name || meta.ROI.Padding != "constant" || task.Name != "landmarks" || lm.Image != want.inputs[0].name ||
				lm.Points != want.outputs[0].name || lm.Variance != want.outputs[1].name || len(lm.Indices) != int(want.outputs[0].shape[1]) {
				return false
			}
			seen := make(map[int]bool, len(lm.Indices))
			for _, index := range lm.Indices {
				if index < 0 || index >= gnmVertexCount || seen[index] {
					return false
				}
				seen[index] = true
			}
		} else {
			g := task.GMR
			if task.Name != "gmr" || meta.ROI.Crop != "face" || meta.ROI.Padding != "replicate" || g["head_name"] != "face" ||
				g["gnm_shape_version"] != "V4_0" || g["gnm_shape_variant"] != "HEAD" || g["rotation_representation"] != "ROTMATS" ||
				g["image_key"] != want.inputs[0].name || g["identity_key"] != want.outputs[0].name || g["expression_key"] != want.outputs[1].name ||
				g["rotations_key"] != want.outputs[2].name || g["translation_key"] != want.outputs[3].name {
				return false
			}
		}
		matched = true
	}
	return matched
}

// Only the TFL3 Model, SignatureDef, SubGraph, Tensor and Buffer tables are
// needed. Offsets are relative to the containing field. A missing scalar uses
// the schema's zero default, including FLOAT32 and tensor index 0.
type gnmFlatReader struct {
	gpu    bool
	source io.ReaderAt
	size   int64
	err    error
}

func (r *gnmFlatReader) read(at int64, n int) []byte {
	data := make([]byte, n)
	if r.err != nil {
		return data
	}
	if at < 0 || at > r.size-int64(n) {
		r.err = io.ErrUnexpectedEOF
		return data
	}
	if _, err := r.source.ReadAt(data, at); err != nil {
		r.err = err
	}
	return data
}

func (r *gnmFlatReader) u32(at int64) int64 {
	if at == 0 {
		return 0
	}
	return int64(binary.LittleEndian.Uint32(r.read(at, 4)))
}

func (r *gnmFlatReader) field(table int64, index int) int64 {
	if table == 0 || r.err != nil {
		return 0
	}
	vtable := table - int64(int32(r.u32(table)))
	header := r.read(vtable, 4)
	size := int(binary.LittleEndian.Uint16(header))
	object := int64(binary.LittleEndian.Uint16(header[2:]))
	if size < 4 || object < 4 || table > r.size-object || vtable > r.size-int64(size) {
		r.err = fmt.Errorf("invalid TFLite table")
		return 0
	}
	if 4+index*2 >= size {
		return 0
	}
	offset := int64(binary.LittleEndian.Uint16(r.read(vtable+4+int64(index*2), 2)))
	if offset == 0 {
		return 0
	}
	if offset < 4 || offset >= object {
		r.err = fmt.Errorf("invalid TFLite field")
		return 0
	}
	return table + offset
}

func (r *gnmFlatReader) ref(field int64) int64 {
	if field == 0 {
		return 0
	}
	offset := r.u32(field)
	if offset < 4 || offset > r.size-field-4 {
		if r.err == nil {
			r.err = fmt.Errorf("invalid TFLite offset")
		}
		return 0
	}
	return field + offset
}

func (r *gnmFlatReader) vector(table int64, field int, maxCount int64) (int64, int64) {
	v := r.ref(r.field(table, field))
	n := r.u32(v)
	if n > maxCount || n*4 > r.size-v-4 {
		r.err = fmt.Errorf("invalid TFLite vector")
		return 0, 0
	}
	return v + 4, n
}

func (r *gnmFlatReader) name(table int64, field int) string {
	pos := r.ref(r.field(table, field))
	n := r.u32(pos)
	if n < 1 || n > 128 {
		return ""
	}
	b := r.read(pos+4, int(n)+1)
	if b[n] != 0 {
		return ""
	}
	return string(b[:n])
}

func (r *gnmFlatReader) checkTensors(sig, graph int64, which int, want []gnmTensor) bool {
	maps, count := r.vector(sig, which, 16)
	indices, n := r.vector(graph, which+1, 16)
	tensors, total := r.vector(graph, 0, 65536)
	if count != int64(len(want)) || n != count {
		return false
	}
	available := make(map[int64]bool)
	for i := range n {
		available[r.u32(indices+4*i)] = true
	}
	seen := map[string]bool{}
	for i := range count {
		mapping := r.ref(maps + 4*i)
		name := r.name(mapping, 0)
		index := r.u32(r.field(mapping, 1))
		expected := slices.IndexFunc(want, func(t gnmTensor) bool { return t.name == name })
		if expected < 0 || seen[name] || index >= total || !available[index] {
			return false
		}
		seen[name] = true
		delete(available, index)
		if !r.tensorMatches(r.ref(tensors+4*index), want[expected]) {
			return false
		}
	}
	return r.err == nil
}

func (r *gnmFlatReader) tensorMatches(tensor int64, want gnmTensor) bool {
	var kind byte
	if f := r.field(tensor, 1); f != 0 {
		kind = r.read(f, 1)[0]
	}
	shape, rank := r.vector(tensor, 0, 8)
	if kind != want.kind || rank != int64(len(want.shape)) {
		return false
	}
	// Named LiteRT signatures may declare dynamic dimensions even when
	// the allocated tensor is concrete. Only the CPU backend can resize.
	var signature, signatureRank int64
	if want.name != "" {
		signature, signatureRank = r.vector(tensor, 7, 8)
		if signatureRank != 0 && signatureRank != rank {
			return false
		}
	}
	for j, d := range want.shape {
		offset := 4 * int64(j)
		if r.u32(shape+offset) != int64(d) {
			return false
		}
		if signatureRank != 0 {
			declared := int32(r.u32(signature + offset))
			if declared != d && (r.gpu || declared != -1) {
				return false
			}
		}
	}
	return r.err == nil
}

// The v4 Mapper executes the primary graph via tensor indices. It does not
// supply the named SignatureDefs used by the two image networks.
func (r *gnmFlatReader) mapperGraph(graph int64) bool {
	tensors, total := r.vector(graph, 0, 65536)
	_, ops := r.vector(graph, 3, 65536)
	if ops == 0 {
		return false
	}
	for side, width := range []int32{383, 68} {
		indices, count := r.vector(graph, side+1, 1)
		if count != 1 {
			return false
		}
		index := r.u32(indices)
		if index >= total || !r.tensorMatches(r.ref(tensors+4*index), gnmTensor{shape: []int32{1, width}}) {
			return false
		}
	}
	return r.err == nil
}

// GMR uses out-of-line weights, GLR embeds byte vectors. Check their extents
// without copying the graph's weights into the projection.
func (r *gnmFlatReader) validBuffers(model int64) bool {
	buffers, n := r.vector(model, 4, 65536)
	weights := false
	for i := range n {
		table := r.ref(buffers + 4*i)
		if offset := r.field(table, 1); offset != 0 {
			length := r.field(table, 2)
			if length == 0 {
				return false
			}
			start := binary.LittleEndian.Uint64(r.read(offset, 8))
			size := binary.LittleEndian.Uint64(r.read(length, 8))
			if start > uint64(r.size) || size > uint64(r.size)-start {
				return false
			}
			weights = weights || size > 0
		} else if data := r.ref(r.field(table, 0)); data != 0 {
			size := r.u32(data)
			if size > r.size-data-4 {
				return false
			}
			weights = weights || size > 0
		}
		if r.err != nil {
			return false
		}
	}
	return weights
}

func probeGNMTFLite(source io.ReaderAt, size int64, slot string, gpu bool) error {
	r := gnmFlatReader{gpu: gpu, source: newModelAssetProbeReaderAt(source, size, 64), size: size}
	header := r.read(0, 8)
	model := int64(binary.LittleEndian.Uint32(header))
	if string(header[4:]) != "TFL3" || r.u32(r.field(model, 0)) != 3 {
		return fmt.Errorf("invalid TFLite model")
	}
	graphs, count := r.vector(model, 2, 64)
	if slot == "mapper" {
		if count == 0 || !r.mapperGraph(r.ref(graphs)) || !r.validBuffers(model) || r.err != nil {
			return fmt.Errorf("incompatible GNM expression mapper tensors or weights")
		}
		return nil
	}
	want := gnmNetwork(slot)
	signatures, n := r.vector(model, 7, 64)
	matched := false
	for i := range n {
		sig := r.ref(signatures + 4*i)
		if r.name(sig, 2) != want.name {
			continue
		}
		index := r.u32(r.field(sig, 4))
		if matched || index >= count {
			return fmt.Errorf("invalid GNM %s signature", slot)
		}
		graph := r.ref(graphs + 4*index)
		_, operators := r.vector(graph, 3, 65536)
		if operators == 0 || !r.checkTensors(sig, graph, 0, want.inputs) || !r.checkTensors(sig, graph, 1, want.outputs) {
			return fmt.Errorf("incompatible GNM %s signature tensors", slot)
		}
		matched = true
	}
	if !matched || !r.validBuffers(model) || r.err != nil {
		return fmt.Errorf("invalid GNM %s signature or weight storage", slot)
	}
	return nil
}
