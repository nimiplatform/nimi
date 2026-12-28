package capabilitydriver

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const gnmVertexCount = 17821

// GNMOpenXRNames returns the XR_ANDROID_face_tracking order shared by the
// expression mapper, the OPENXR_HEAD model and the exported rig.
func GNMOpenXRNames() []string {
	return strings.Fields(`
    brow_lowerer_l brow_lowerer_r cheek_puff_l cheek_puff_r
    cheek_raiser_l cheek_raiser_r cheek_suck_l cheek_suck_r
    chin_raiser_b chin_raiser_t dimpler_l dimpler_r eyes_closed_l eyes_closed_r
    eyes_look_down_l eyes_look_down_r eyes_look_left_l eyes_look_left_r
    eyes_look_right_l eyes_look_right_r eyes_look_up_l eyes_look_up_r
    inner_brow_raiser_l inner_brow_raiser_r jaw_drop jaw_sideways_left
    jaw_sideways_right jaw_thrust lid_tightener_l lid_tightener_r
    lip_corner_depressor_l lip_corner_depressor_r lip_corner_puller_l lip_corner_puller_r
    lip_funneler_lb lip_funneler_lt lip_funneler_rb lip_funneler_rt
    lip_pressor_l lip_pressor_r lip_pucker_l lip_pucker_r
    lip_stretcher_l lip_stretcher_r lip_suck_lb lip_suck_lt lip_suck_rb lip_suck_rt
    lip_tightener_l lip_tightener_r lips_toward lower_lip_depressor_l lower_lip_depressor_r
    mouth_left mouth_right nose_wrinkler_l nose_wrinkler_r
    outer_brow_raiser_l outer_brow_raiser_r upper_lid_raiser_l upper_lid_raiser_r
    upper_lip_raiser_l upper_lip_raiser_r tongue_out tongue_left tongue_right tongue_up tongue_down
`)
}

type gnmArray struct {
	dtype string
	shape []int
}

// These dimensions are part of the v4 fitting layout. In particular the two
// identity bases are different and must never be used interchangeably.
func gnmShapeSchema(slot string) map[string]gnmArray {
	identity, expression := 253, 383
	if slot == "openxr_head" {
		identity, expression = 126, 68
	}
	const n = gnmVertexCount
	return map[string]gnmArray{
		"version": {"<U", nil}, "variant": {"<U", nil},
		"template_vertex_positions":                {"<f4", []int{n, 3}},
		"template_joint_positions":                 {"<f4", []int{4, 3}},
		"vertex_identity_basis":                    {"<f4", []int{identity, n, 3}},
		"joint_identity_basis":                     {"<f4", []int{identity, 4, 3}},
		"identity_names":                           {"<U", []int{identity}},
		"expression_basis":                         {"<f4", []int{expression, n, 3}},
		"expression_names":                         {"<U", []int{expression}},
		"joint_names":                              {"<U", []int{4}},
		"joint_parent_indices":                     {"<i4", []int{4}},
		"skinning_weights":                         {"<f4", []int{4, n}},
		"quads":                                    {"<i4", []int{17662, 4}},
		"quad_uvs":                                 {"<f4", []int{17662, 4, 2}},
		"triangles":                                {"<i4", []int{35324, 3}},
		"triangle_uvs":                             {"<f4", []int{35324, 3, 2}},
		"vertex_group_names":                       {"<U", []int{-1}},
		"vertex_groups":                            {"<f4", []int{-1, n}},
		"mirror_indices":                           {"<i4", []int{n}},
		"joint_regressor":                          {"<f4", []int{4, n}},
		"mesh_component_names":                     {"<U", []int{6}},
		"pose_correctives_regressor":               {"<f4", []int{36, n * 3}},
		"bone_aligned_template_joint_orientations": {"<f4", []int{4, 3, 3}},
	}
}

// Parse the primitive, C-order subset emitted by numpy.savez. Object arrays,
// structured dtypes, and extra header keys are not accepted.
func readGNMArray(f *zip.File, want gnmArray, pattern *regexp.Regexp, readData bool, groupCount *int) ([]byte, error) {
	src, err := f.Open()
	if err != nil {
		return nil, fmt.Errorf("open NPY: %w", err)
	}
	defer func() { _ = src.Close() }()
	var prefix [10]byte
	if _, err := io.ReadFull(src, prefix[:]); err != nil {
		return nil, fmt.Errorf("NPY prefix: %w", err)
	}
	if string(prefix[:8]) != "\x93NUMPY\x01\x00" {
		return nil, fmt.Errorf("expected NPY 1.0")
	}
	length := int(binary.LittleEndian.Uint16(prefix[8:]))
	if length < 1 || length > 4096 {
		return nil, fmt.Errorf("invalid NPY header length")
	}
	header := make([]byte, length)
	if _, err := io.ReadFull(src, header); err != nil {
		return nil, fmt.Errorf("NPY header: %w", err)
	}
	parts := pattern.FindStringSubmatch(string(header))
	if parts == nil {
		return nil, fmt.Errorf("unsupported NPY header")
	}
	width := 4
	if want.dtype == "<U" && strings.HasPrefix(parts[1], "<U") {
		chars, err := strconv.Atoi(parts[1][2:])
		if err != nil || chars <= 0 || chars > 128 {
			return nil, fmt.Errorf("invalid NPY Unicode width")
		}
		width *= chars
	} else if parts[1] != want.dtype {
		return nil, fmt.Errorf("invalid NPY type %q", parts[1])
	}
	dims := strings.Split(strings.TrimSuffix(strings.TrimSpace(parts[2]), ","), ",")
	if parts[2] == "" {
		dims = nil
	}
	if len(dims) != len(want.shape) || (len(dims) == 1 && !strings.HasSuffix(strings.TrimSpace(parts[2]), ",")) {
		return nil, fmt.Errorf("invalid NPY rank")
	}
	n := width
	for i, d := range want.shape {
		// Only the group table varies by consumer. Its labels and weight
		// matrix must agree, within the v4 group's original allocation.
		if d == -1 {
			if *groupCount == 0 {
				rows, err := strconv.Atoi(strings.TrimSpace(dims[i]))
				if err != nil || rows < 1 || rows > 46 {
					return nil, fmt.Errorf("invalid GNM vertex group count")
				}
				*groupCount = rows
			}
			d = *groupCount
		}
		if strings.TrimSpace(dims[i]) != strconv.Itoa(d) {
			return nil, fmt.Errorf("invalid NPY shape")
		}
		n *= d
	}
	if uint64(n+len(prefix)+length) != f.UncompressedSize64 {
		return nil, fmt.Errorf("NPY payload length mismatch")
	}
	if !readData {
		return nil, nil
	}
	data, err := io.ReadAll(io.LimitReader(src, int64(n)+1))
	if err != nil {
		return nil, fmt.Errorf("NPY payload: %w", err)
	}
	if len(data) != n {
		return nil, io.ErrUnexpectedEOF
	}
	return data, nil
}

func gnmUnicode(data []byte, n int) []string {
	width := len(data) / n
	result := make([]string, n)
	for i := range result {
		row := data[i*width : (i+1)*width]
		var s strings.Builder
		for k := 0; k < len(row); k += 4 {
			value := binary.LittleEndian.Uint32(row[k:])
			s.WriteRune(rune(value))
		}
		result[i] = strings.TrimRight(s.String(), "\x00")
	}
	return result
}

// GMR assigns both HEAD coefficient vectors by position. The Mapper consumes
// the same expression order during tracking.
func appendGNMCoefficients(names []string, prefix string, count int) []string {
	for i := range count {
		names = append(names, fmt.Sprintf("%s_%03d", prefix, i))
	}
	return names
}

func gnmIdentityNames() []string {
	names := appendGNMCoefficients(make([]string, 0, 253), "head", 170)
	names = appendGNMCoefficients(names, "eyes", 3)
	return appendGNMCoefficients(names, "teeth", 80)
}

func gnmExpressionNames() []string {
	names := appendGNMCoefficients(make([]string, 0, 383), "left_eye_region", 100)
	names = appendGNMCoefficients(names, "right_eye_region", 100)
	names = appendGNMCoefficients(names, "lower_face_region", 150)
	names = appendGNMCoefficients(append(names, "tongue_mean"), "tongue", 31)
	return append(names, "pupils_000")
}

func validGNMShapeValues(slot, key string, data []byte) bool {
	switch key {
	case "variant":
		return gnmUnicode(data, 1)[0] == slot
	case "version":
		return gnmUnicode(data, 1)[0] == "4.0"
	case "rotation_frame":
		return gnmUnicode(data, 1)[0] == "world_aligned"
	case "joint_names":
		return slices.Equal(gnmUnicode(data, 4), []string{"neck", "head", "left_eye", "right_eye"})
	case "joint_parent_indices":
		for i, parent := range []int32{-1, 0, 1, 1} {
			if int32(binary.LittleEndian.Uint32(data[i*4:])) != parent {
				return false
			}
		}
	case "identity_names":
		return slices.Equal(gnmUnicode(data, 253), gnmIdentityNames())
	case "expression_names":
		if slot == "head" {
			return slices.Equal(gnmUnicode(data, 383), gnmExpressionNames())
		}
		return slices.Equal(gnmUnicode(data, 68), GNMOpenXRNames())
	case "triangles":
		for i := 0; i < len(data); i += 4 {
			if binary.LittleEndian.Uint32(data[i:]) >= gnmVertexCount {
				return false
			}
		}
	case "template_vertex_positions", "template_joint_positions", "skinning_weights":
		for i := 0; i < len(data); i += 4 {
			bits := binary.LittleEndian.Uint32(data[i:])
			if bits&0x7f800000 == 0x7f800000 {
				return false
			}
			if key == "skinning_weights" && (math.Float32frombits(bits) < 0 || math.Float32frombits(bits) > 1) {
				return false
			}
		}
	}
	return true
}

func checkGNMHeadGroups(groups []string, track bool) error {
	// Both fitters query these groups for eyelid and oral collisions.
	// The remaining collision masks are bundled with the fitter.
	required := "left right upper_lip_region lower_lip_region left_cheek_region right_cheek_region upper_teeth_and_gums lower_teeth_and_gums"
	if !track {
		required += " skin skin_exterior left_eye right_eye eye_interiors eye_exteriors tongue eyes irises pupils gums teeth upper_lip lower_lip mouth_sock eye_sockets"
	}
	for _, name := range strings.Fields(required) {
		if !slices.Contains(groups, name) {
			return fmt.Errorf("missing GNM HEAD group %q", name)
		}
	}
	return nil
}

func probeGNMShape(source io.ReaderAt, size int64, slot string, track bool) ([]byte, error) {
	z, err := zip.NewReader(source, size)
	if err != nil {
		return nil, fmt.Errorf("GNM shape archive: %w", err)
	}
	schema := gnmShapeSchema(slot)
	// Re-exported v4 models can spell out the default coordinate frame.
	schema["rotation_frame"] = gnmArray{"<U", nil}
	pattern := regexp.MustCompile(`^\{\s*'descr':\s*'(<(?:U[0-9]+|i4|f4))',\s*'fortran_order':\s*False,\s*'shape':\s*\(([0-9, ]*)\),\s*\}\s*\n$`)
	shared := []string{"triangles", "template_vertex_positions", "template_joint_positions", "skinning_weights"}
	// A content-derived comparison between slots, never a recommended-model hash.
	topology := make(map[string][]byte)
	var groupCount int
	for _, f := range z.File {
		key, ok := strings.CutSuffix(f.Name, ".npy")
		want, known := schema[key]
		if !ok || !known {
			return nil, fmt.Errorf("unexpected or repeated GNM array %q", f.Name)
		}
		delete(schema, key)
		sharedArray := slices.Contains(shared, key)
		inspect := sharedArray || key == "joint_parent_indices" || key == "variant" || key == "version" || key == "joint_names" ||
			key == "rotation_frame" || key == "expression_names" || (slot == "head" && (key == "identity_names" || key == "vertex_group_names"))
		data, err := readGNMArray(f, want, pattern, inspect, &groupCount)
		if err != nil {
			return nil, fmt.Errorf("GNM %s: %w", key, err)
		}
		if key == "vertex_group_names" && slot == "head" {
			if err := checkGNMHeadGroups(gnmUnicode(data, groupCount), track); err != nil {
				return nil, err
			}
		} else if inspect && !validGNMShapeValues(slot, key, data) {
			return nil, fmt.Errorf("incompatible GNM %s", key)
		}
		if sharedArray {
			topology[key] = data
		}
	}
	delete(schema, "rotation_frame")
	if len(schema) != 0 {
		return nil, fmt.Errorf("incomplete GNM shape archive")
	}
	digest := sha256.New()
	for _, key := range shared {
		digest.Write(topology[key])
	}
	return digest.Sum([]byte(slot)), nil
}
