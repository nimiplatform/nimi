package runtimeagent

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

const (
	bodyRole       = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR
	motionRole     = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_MOTION
	backgroundRole = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND
	vrmaFormat     = runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRMA
	glbFormat      = runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_GLB
)

type glbNodeRef struct{ Node *int }
type glbTextureRef struct {
	Index    *int
	TexCoord int
}
type glbWork struct {
	Scene              *int
	Scenes             []struct{ Nodes []int }
	ExtensionsRequired []string
	Skins              []json.RawMessage
	Samplers           []struct{ MagFilter, MinFilter, WrapS, WrapT int }
	Textures           []struct{ Source, Sampler *int }
	Materials          []struct {
		PBRMetallicRoughness struct {
			BaseColorTexture, MetallicRoughnessTexture *glbTextureRef
			BaseColorFactor                            []float64
		}
		AlphaMode                                        string
		NormalTexture, OcclusionTexture, EmissiveTexture *glbTextureRef
		Extensions                                       map[string]json.RawMessage
	}
	Asset struct {
		Version string
		Extras  struct{ BodySha256, Trigger, End string }
	}
	ExtensionsUsed []string
	Extensions     map[string]json.RawMessage
	Nodes          []struct {
		Mesh, Skin                                    *int
		Matrix, Translation, Rotation, Scale, Weights []float64
		Children                                      []int
	}
	Buffers []struct {
		ByteLength int
		URI        *string
	}
	BufferViews []struct {
		Buffer                                     *int
		ByteLength, ByteOffset, ByteStride, Target int
	}
	Images []struct {
		BufferView *int
		MimeType   string
		URI        *string
	}
	Accessors []struct {
		BufferView                       *int
		ByteOffset, Count, ComponentType int
		Type                             string
		Normalized                       bool
		Min, Max                         []float64
		Sparse                           *struct {
			Count           int
			Indices, Values struct {
				BufferView                *int
				ByteOffset, ComponentType int
			}
		}
	}
	Meshes []struct {
		Weights    []float64
		Primitives []struct {
			Material, Mode *int
			Targets        []map[string]int
			Attributes     map[string]int
			Indices        *int
		}
	}
	Animations []struct {
		Name     string
		Channels []struct {
			Sampler *int
			Target  struct {
				Node *int
				Path string
			}
		}
		Samplers []struct {
			Input, Output *int
			Interpolation string
		}
	}
}

// A glTF header alone establishes neither a body nor an executable clip.
// Admit self-contained GLBs and check all sampled channel ranges before storage.
func parseWorkGLB(content []byte, motion bool) (*glbWork, []byte, error) {
	invalid := errors.New("invalid or incomplete VRM work")
	u32 := binary.LittleEndian.Uint32
	if len(content) < 28 || string(content[:4]) != "glTF" || u32(content[4:]) != 2 || int(u32(content[8:])) != len(content) || u32(content[16:]) != 0x4e4f534a {
		return nil, nil, invalid
	}
	end := 20 + int(u32(content[12:]))
	if end%4 != 0 || end > len(content)-8 || u32(content[end+4:]) != 0x004e4942 || int(u32(content[end:])) != len(content)-end-8 {
		return nil, nil, invalid
	}
	var g glbWork
	if json.Unmarshal(content[20:end], &g) != nil || g.Asset.Version != "2.0" || len(g.Nodes) == 0 || len(g.Buffers) != 1 || g.Buffers[0].URI != nil {
		return nil, nil, invalid
	}
	data := content[end+8:]
	size := g.Buffers[0].ByteLength
	if size <= 0 || size > len(data) || len(data)-size > 3 {
		return nil, nil, invalid
	}
	valid := glbIndex
	for _, v := range g.BufferViews {
		if (v.Buffer == nil || *v.Buffer != 0) || v.ByteLength <= 0 || v.ByteOffset < 0 || v.ByteOffset > size-v.ByteLength {
			return nil, nil, invalid
		}
	}
	for _, img := range g.Images {
		if img.URI != nil || !valid(img.BufferView, len(g.BufferViews)) {
			return nil, nil, invalid
		}
	}
	for _, a := range g.Accessors {
		if a.Count < 1 || a.ByteOffset < 0 {
			return nil, nil, invalid
		}
		width := map[string]int{"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}[a.Type] * map[int]int{5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}[a.ComponentType]
		if width == 0 {
			return nil, nil, invalid
		}
		if sp := a.Sparse; sp != nil {
			if motion || sp.Count < 1 || sp.Count > a.Count || !valid(sp.Indices.BufferView, len(g.BufferViews)) || !valid(sp.Values.BufferView, len(g.BufferViews)) {
				return nil, nil, invalid
			}
			iw := map[int]int{5121: 1, 5123: 2, 5125: 4}[sp.Indices.ComponentType]
			if iw == 0 || sp.Indices.ByteOffset < 0 || sp.Values.ByteOffset < 0 || sp.Count > (g.BufferViews[*sp.Indices.BufferView].ByteLength-sp.Indices.ByteOffset)/iw || sp.Count > (g.BufferViews[*sp.Values.BufferView].ByteLength-sp.Values.ByteOffset)/width {
				return nil, nil, invalid
			}
			if a.BufferView == nil && a.ByteOffset == 0 {
				continue
			}
		}
		if !valid(a.BufferView, len(g.BufferViews)) {
			return nil, nil, invalid
		}
		v := g.BufferViews[*a.BufferView]
		step := v.ByteStride
		if step == 0 {
			step = width
		}
		if width == 0 || step < width || step > 252 || a.ByteOffset > v.ByteLength-width || a.Count-1 > (v.ByteLength-width-a.ByteOffset)/step {
			return nil, nil, invalid
		}
	}
	for _, n := range g.Nodes {
		if n.Mesh != nil && !valid(n.Mesh, len(g.Meshes)) {
			return nil, nil, invalid
		}
		for _, child := range n.Children {
			if child < 0 || child >= len(g.Nodes) {
				return nil, nil, invalid
			}
		}
	}
	return &g, data[:size], nil
}

func validateWorkGLB(content []byte, motion bool, bodyDigest string) error {
	g, data, err := parseWorkGLB(content, motion)
	if err != nil {
		return err
	}
	invalid := errors.New("invalid or incomplete VRM work")
	valid := glbIndex
	u32 := binary.LittleEndian.Uint32
	extension := "VRMC_vrm"
	if motion {
		extension = "VRMC_vrm_animation"
	}
	var ext struct {
		SpecVersion string
		Humanoid    *struct{ HumanBones map[string]glbNodeRef }
		Expressions struct{ Preset, Custom map[string]glbNodeRef }
		LookAt      glbNodeRef
	}
	if !slices.Contains(g.ExtensionsUsed, extension) || json.Unmarshal(g.Extensions[extension], &ext) != nil || ext.SpecVersion != "1.0" {
		return invalid
	}
	// VRMA may omit humanoid entirely. When present, its skeleton includes
	// the required VRM bones even when only a single bone is animated.
	if ext.Humanoid == nil && !motion {
		return invalid
	}
	if ext.Humanoid != nil {
		for _, name := range []string{"hips", "spine", "head", "leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand", "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"} {
			if ext.Humanoid.HumanBones[name].Node == nil {
				return invalid
			}
		}
	}
	if !motion {
		for _, b := range ext.Humanoid.HumanBones {
			if !valid(b.Node, len(g.Nodes)) {
				return invalid
			}
		}
		if len(g.Meshes) == 0 {
			return invalid
		}
		for _, m := range g.Meshes {
			if len(m.Primitives) == 0 {
				return invalid
			}
			for _, p := range m.Primitives {
				i, ok := p.Attributes["POSITION"]
				if !ok || i < 0 || i >= len(g.Accessors) || g.Accessors[i].Type != "VEC3" || (p.Indices != nil && !valid(p.Indices, len(g.Accessors))) {
					return invalid
				}
			}
		}
		return nil
	}
	extras := g.Asset.Extras
	if extras.BodySha256 != "" && (len(extras.BodySha256) != 64 || (bodyDigest != "" && extras.BodySha256 != bodyDigest)) || extras.Trigger != "" && extras.Trigger != "listening" || extras.End != "" && extras.End != "return" {
		return invalid
	}
	// Each node has one semantic owner. Consume each permitted property
	// once per clip: hips may have both a translation and a rotation.
	const (
		rotate = 1 << iota
		translate
	)
	available := make(map[int]int)
	bind := func(node *int, paths int) bool {
		if !valid(node, len(g.Nodes)) {
			return false
		}
		if _, exists := available[*node]; exists {
			return false
		}
		available[*node] = paths
		return true
	}
	if ext.Humanoid != nil {
		for name, bone := range ext.Humanoid.HumanBones {
			paths := 0
			switch name {
			case "hips":
				paths = rotate | translate
			case "spine", "chest", "upperChest", "neck", "head", "jaw":
				paths = rotate
			default:
				if vrmaLimb(name) {
					paths = rotate
				}
			}
			if !bind(bone.Node, paths) {
				return invalid
			}
		}
	}
	for name, expression := range ext.Expressions.Preset {
		if !vrmaExpressionName(name, true) || !bind(expression.Node, translate) {
			return invalid
		}
	}
	for name, expression := range ext.Expressions.Custom {
		if !vrmaExpressionName(name, false) || !bind(expression.Node, translate) {
			return invalid
		}
	}
	if ext.LookAt.Node != nil && !bind(ext.LookAt.Node, rotate) {
		return invalid
	}
	if len(g.Animations) != 1 || len(g.Animations[0].Channels) == 0 {
		return invalid
	}
	clip := g.Animations[0]
	for _, c := range clip.Channels {
		if !valid(c.Sampler, len(clip.Samplers)) || !valid(c.Target.Node, len(g.Nodes)) {
			return invalid
		}
		node := *c.Target.Node
		var path int
		var expected string
		switch c.Target.Path {
		case "rotation":
			path, expected = rotate, "VEC4"
		case "translation":
			path, expected = translate, "VEC3"
		}
		if available[node]&path == 0 || g.Nodes[node].Matrix != nil {
			return invalid
		}
		available[node] &^= path
		s := clip.Samplers[*c.Sampler]
		if !valid(s.Input, len(g.Accessors)) || !valid(s.Output, len(g.Accessors)) {
			return invalid
		}
		input, output := g.Accessors[*s.Input], g.Accessors[*s.Output]
		count := input.Count
		switch s.Interpolation {
		case "", "LINEAR", "STEP":
		case "CUBICSPLINE":
			if count < 2 {
				return invalid
			}
			count *= 3
		default:
			return invalid
		}
		if input.Type != "SCALAR" || input.ComponentType != 5126 || output.Type != expected || output.ComponentType != 5126 || output.Count != count {
			return invalid
		}
		for _, idx := range []int{*s.Input, *s.Output} {
			a := g.Accessors[idx]
			v := g.BufferViews[*a.BufferView]
			n := map[string]int{"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a.Type]
			if a.Normalized || a.ByteOffset%4 != 0 || v.ByteOffset%4 != 0 || v.ByteStride != 0 || v.Target != 0 {
				return invalid
			}
			step := n * 4
			prev := float32(-1)
			for i := 0; i < a.Count; i++ {
				var norm float64
				for k := 0; k < n; k++ {
					value := math.Float32frombits(u32(data[v.ByteOffset+a.ByteOffset+i*step+k*4:]))
					if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) || n == 1 && (value < 0 || value <= prev) {
						return invalid
					}
					norm += float64(value) * float64(value)
					prev = value
				}
				// CUBICSPLINE stores [in tangent, value, out tangent] for
				// each key. Derivatives need not be unit quaternions.
				if n == 4 && (s.Interpolation != "CUBICSPLINE" || i%3 == 1) && math.Abs(norm-1) > 1e-3 {
					return invalid
				}
			}
		}
	}
	return nil
}

// VRMC_vrm_animation 1.0 permits bone rotations on these paired limbs.
// Eye direction belongs exclusively to LookAt.
func vrmaLimb(name string) bool {
	part, ok := strings.CutPrefix(name, "left")
	if !ok {
		if part, ok = strings.CutPrefix(name, "right"); !ok {
			return false
		}
	}
	switch part {
	case "UpperLeg", "LowerLeg", "Foot", "Toes", "Shoulder", "UpperArm", "LowerArm", "Hand",
		"ThumbMetacarpal", "ThumbProximal", "ThumbDistal",
		"IndexProximal", "IndexIntermediate", "IndexDistal",
		"MiddleProximal", "MiddleIntermediate", "MiddleDistal",
		"RingProximal", "RingIntermediate", "RingDistal",
		"LittleProximal", "LittleIntermediate", "LittleDistal":
		return true
	default:
		return false
	}
}

func vrmaExpressionName(name string, preset bool) bool {
	switch name {
	case "lookUp", "lookDown", "lookLeft", "lookRight":
		return false
	case "happy", "angry", "sad", "relaxed", "surprised", "aa", "ih", "ou", "ee", "oh", "blink", "blinkLeft", "blinkRight", "neutral":
		return preset
	default:
		return !preset
	}
}
