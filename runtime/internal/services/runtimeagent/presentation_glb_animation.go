package runtimeagent

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"math"
	"slices"
)

func glbIndex(i *int, n int) bool { return i != nil && *i >= 0 && *i < n }

// Admit the interoperable desktop clip emitted by layered artwork tools.
// The renderer loads texture-backed triangles with a named weight animation.
func validateAnimatedGLB(content []byte) error {
	g, data, err := parseWorkGLB(content, false)
	if err != nil || len(g.Extensions) != 0 || len(g.Skins) != 0 || len(g.Meshes) == 0 || len(g.Animations) == 0 || len(g.Scenes) == 0 {
		return errors.New("Select a self-contained animated glTF 2.0 scene.")
	}
	for _, ext := range append(g.ExtensionsRequired, g.ExtensionsUsed...) {
		if ext != "KHR_materials_unlit" {
			return errors.New("Unsupported glTF extension.")
		}
	}
	if !g.validTextures(data) {
		return errors.New("Missing or invalid embedded material or texture.")
	}
	reachable := g.sceneNodes()
	if len(reachable) == 0 {
		return errors.New("Invalid glTF scene hierarchy.")
	}
	a := g.vertexData(data)
	if len(a) == 0 || !g.validMeshes(a) {
		return errors.New("Invalid vertex data, mesh or morph target.")
	}
	if !g.movingClip(a, reachable) {
		return errors.New("A Listening morph clip must move the selected mesh.")
	}
	return nil
}

func (g *glbWork) sceneNodes() map[int]bool {
	scene := 0
	if g.Scene != nil {
		scene = *g.Scene
	}
	if scene < 0 || scene >= len(g.Scenes) {
		return nil
	}
	parents := make([]bool, len(g.Nodes))
	for _, node := range g.Nodes {
		if node.Skin != nil || node.Matrix != nil && len(node.Matrix) != 16 || node.Scale != nil && len(node.Scale) != 3 || node.Rotation != nil && len(node.Rotation) != 4 || node.Translation != nil && len(node.Translation) != 3 {
			return nil
		}
		if node.Scale != nil && (node.Scale[0] == 0 || node.Scale[1] == 0) {
			return nil
		}
		if node.Matrix != nil && node.Matrix[15] != 1 {
			return nil
		}
		if node.Rotation != nil {
			var norm float64
			for _, v := range node.Rotation {
				norm += v * v
			}
			if math.Abs(norm-1) > 1e-3 {
				return nil
			}
		}
		if node.Matrix != nil && (node.Scale != nil || node.Translation != nil || node.Rotation != nil) {
			return nil
		}
		if node.Weights != nil && (node.Mesh == nil || len(g.Meshes[*node.Mesh].Primitives) == 0 || len(node.Weights) != len(g.Meshes[*node.Mesh].Primitives[0].Targets)) {
			return nil
		}
		for _, child := range node.Children {
			if parents[child] {
				return nil
			}
			parents[child] = true
		}
	}
	// A cycle can also be hidden outside the active scene.
	roots := make([]int, 0, len(parents))
	for i, child := range parents {
		if !child {
			roots = append(roots, i)
		}
	}
	for i := 0; i < len(roots); i++ {
		roots = append(roots, g.Nodes[roots[i]].Children...)
	}
	if len(roots) != len(g.Nodes) {
		return nil
	}
	for _, s := range g.Scenes {
		for _, n := range s.Nodes {
			if n < 0 || n >= len(parents) || parents[n] {
				return nil
			}
		}
	}
	seen := map[int]bool{}
	queue := slices.Clone(g.Scenes[scene].Nodes)
	for len(queue) > 0 {
		i := queue[0]
		queue = queue[1:]
		if seen[i] {
			return nil
		}
		seen[i] = true
		queue = append(queue, g.Nodes[i].Children...)
	}
	return seen
}

func decodedBytesPerPixel(format string, model color.Model) int {
	switch model {
	case color.RGBA64Model, color.NRGBA64Model:
		return 8
	case color.Gray16Model, color.Alpha16Model:
		// A 16-bit grayscale PNG with a tRNS chunk decodes into image.NRGBA64 (8 B/px).
		if format == "png" {
			return 8
		}
		return 2
	case color.GrayModel, color.AlphaModel:
		// An 8-bit grayscale PNG with a tRNS chunk decodes into image.NRGBA (4 B/px).
		if format == "png" {
			return 4
		}
		return 1
	default:
		return 4
	}
}

func (g *glbWork) validTextures(data []byte) bool {
	// Limit the aggregate decompressed byte footprint, including aliased views.
	remainingBytes := maxPresentationAvatarAssetBytes
	for _, imageRef := range g.Images {
		view := g.BufferViews[*imageRef.BufferView]
		if view.ByteStride != 0 || view.Target != 0 {
			return false
		}
		encoded := data[view.ByteOffset : view.ByteOffset+view.ByteLength]
		config, format, err := image.DecodeConfig(bytes.NewReader(encoded))
		bytesPerPixel := decodedBytesPerPixel(format, config.ColorModel)
		if err != nil || format != "png" && format != "jpeg" || imageRef.MimeType != "image/"+format ||
			config.Width < 1 || config.Height < 1 || config.Width > 8192 || config.Height > 8192 ||
			bytesPerPixel <= 0 || config.Height > remainingBytes/bytesPerPixel || config.Width > remainingBytes/(config.Height*bytesPerPixel) {
			return false
		}
		if format == "png" && !bytes.HasSuffix(encoded, []byte("IEND\xaeB\x60\x82")) {
			return false
		}
		remainingBytes -= config.Width * config.Height * bytesPerPixel
		raster, _, err := image.Decode(bytes.NewReader(encoded))
		if err != nil || !hasPaint(raster) {
			return false
		}
	}
	for _, s := range g.Samplers {
		if !slices.Contains([]int{0, 9728, 9729}, s.MagFilter) || !slices.Contains([]int{0, 9728, 9729, 9984, 9985, 9986, 9987}, s.MinFilter) {
			return false
		}
		for _, w := range []int{s.WrapS, s.WrapT} {
			if !slices.Contains([]int{0, 33071, 33648, 10497}, w) {
				return false
			}
		}
	}
	for _, tex := range g.Textures {
		if !glbIndex(tex.Source, len(g.Images)) || tex.Sampler != nil && !glbIndex(tex.Sampler, len(g.Samplers)) {
			return false
		}
	}
	for _, material := range g.Materials {
		for ext := range material.Extensions {
			if ext != "KHR_materials_unlit" || !slices.Contains(g.ExtensionsUsed, ext) {
				return false
			}
		}
		color := material.PBRMetallicRoughness
		if color.BaseColorTexture == nil || !slices.Contains([]string{"", "OPAQUE", "MASK", "BLEND"}, material.AlphaMode) {
			return false
		}
		if rgba := color.BaseColorFactor; rgba != nil {
			if len(rgba) != 4 {
				return false
			}
			for _, c := range rgba {
				if c < 0 || c > 1 {
					return false
				}
			}
		}
		for _, ref := range []*glbTextureRef{color.BaseColorTexture, color.MetallicRoughnessTexture, material.NormalTexture, material.OcclusionTexture, material.EmissiveTexture} {
			if ref != nil && (!glbIndex(ref.Index, len(g.Textures)) || ref.TexCoord != 0) {
				return false
			}
		}
	}
	return true
}

func hasPaint(img image.Image) bool {
	b := img.Bounds()
	if b.Empty() {
		return false
	}
	switch v := img.(type) {
	case *image.YCbCr, *image.Gray, *image.Gray16, *image.CMYK:
		return true
	case *image.RGBA:
		for y := 0; y < b.Dy(); y++ {
			row := v.Pix[y*v.Stride : y*v.Stride+b.Dx()*4]
			for x := 3; x < len(row); x += 4 {
				if row[x] > 0 {
					return true
				}
			}
		}
		return false
	case *image.NRGBA:
		for y := 0; y < b.Dy(); y++ {
			row := v.Pix[y*v.Stride : y*v.Stride+b.Dx()*4]
			for x := 3; x < len(row); x += 4 {
				if row[x] > 0 {
					return true
				}
			}
		}
		return false
	case *image.RGBA64:
		for y := 0; y < b.Dy(); y++ {
			row := v.Pix[y*v.Stride : y*v.Stride+b.Dx()*8]
			for x := 6; x < len(row); x += 8 {
				if row[x] != 0 || row[x+1] != 0 {
					return true
				}
			}
		}
		return false
	case *image.NRGBA64:
		for y := 0; y < b.Dy(); y++ {
			row := v.Pix[y*v.Stride : y*v.Stride+b.Dx()*8]
			for x := 6; x < len(row); x += 8 {
				if row[x] != 0 || row[x+1] != 0 {
					return true
				}
			}
		}
		return false
	}
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, alpha := img.At(x, y).RGBA(); alpha > 0 {
				return true
			}
		}
	}
	return false
}

type denseAccessor struct {
	data                   []byte
	count, step, component int
	kind                   string
}

func (a denseAccessor) number(i, k int) float64 {
	b := a.data[i*a.step:]
	switch a.component {
	case 5121:
		return float64(b[0])
	case 5123:
		return float64(binary.LittleEndian.Uint16(b))
	case 5125:
		return float64(binary.LittleEndian.Uint32(b))
	default:
		return float64(math.Float32frombits(binary.LittleEndian.Uint32(b[k*4:])))
	}
}

// parseWorkGLB has already bounded every accessor against the binary chunk.
func (g *glbWork) vertexData(data []byte) []denseAccessor {
	result := make([]denseAccessor, len(g.Accessors))
	budget := maxPresentationAvatarAssetBytes
	for i, a := range g.Accessors {
		if a.Sparse != nil || a.Normalized || a.BufferView == nil {
			return nil
		}
		width := map[int]int{5121: 1, 5123: 2, 5125: 4, 5126: 4}[a.ComponentType]
		components := map[string]int{"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a.Type]
		v := g.BufferViews[*a.BufferView]
		start := v.ByteOffset + a.ByteOffset
		if a.Min != nil && len(a.Min) != components || a.Max != nil && len(a.Max) != components {
			return nil
		}
		if a.Min != nil && a.Max != nil {
			for k, min := range a.Min {
				if min > a.Max[k] {
					return nil
				}
			}
		}
		if width == 0 || components == 0 || a.ComponentType != 5126 && components != 1 || start%width != 0 || a.ByteOffset%width != 0 ||
			v.ByteStride%4 != 0 || v.Target != 0 && v.Target != 34962 && v.Target != 34963 {
			return nil
		}
		step := v.ByteStride
		if step == 0 {
			step = width * components
		}
		budget -= a.Count * width * components
		if budget < 0 {
			return nil
		}
		result[i] = denseAccessor{data[start : v.ByteOffset+v.ByteLength], a.Count, step, a.ComponentType, a.Type}
		if a.ComponentType == 5126 {
			for j := 0; j < a.Count; j++ {
				for k := 0; k < components; k++ {
					n := result[i].number(j, k)
					if math.IsInf(n, 0) || math.IsNaN(n) {
						return nil
					}
				}
			}
		}
	}
	return result
}

func (g *glbWork) validMeshes(data []denseAccessor) bool {
	budget := maxPresentationAvatarAssetBytes
	for _, m := range g.Meshes {
		if len(m.Primitives) == 0 {
			return false
		}
		count := len(m.Primitives[0].Targets)
		if m.Weights != nil && len(m.Weights) != count {
			return false
		}
		for _, p := range m.Primitives {
			if len(p.Targets) != count || !glbIndex(p.Material, len(g.Materials)) || p.Mode != nil && *p.Mode != 4 {
				return false
			}
			pos, ok := p.Attributes["POSITION"]
			if !ok || pos < 0 || pos >= len(data) || data[pos].kind != "VEC3" || data[pos].count < 3 {
				return false
			}
			if len(g.Accessors[pos].Min) != 3 || len(g.Accessors[pos].Max) != 3 {
				return false
			}
			verts := data[pos].count
			if _, ok := p.Attributes["TEXCOORD_0"]; !ok {
				return false
			}
			for name, index := range p.Attributes {
				kind := map[string]string{"POSITION": "VEC3", "TEXCOORD_0": "VEC2", "NORMAL": "VEC3", "TANGENT": "VEC4"}[name]
				if index < 0 || index >= len(data) || data[index].kind != kind || data[index].count != verts {
					return false
				}
			}
			if p.Indices != nil {
				if !glbIndex(p.Indices, len(data)) {
					return false
				}
				idx := data[*p.Indices]
				view := g.BufferViews[*g.Accessors[*p.Indices].BufferView]
				if view.Target == 34962 || view.ByteStride != 0 {
					return false
				}
				budget -= idx.count
				if budget < 0 {
					return false
				}
				if idx.component == 5126 || idx.kind != "SCALAR" || idx.count%3 != 0 {
					return false
				}
				for i := 0; i < idx.count; i++ {
					if idx.number(i, 0) >= float64(verts) {
						return false
					}
				}
			} else if verts%3 != 0 {
				return false
			}
			for _, target := range p.Targets {
				if _, ok := target["POSITION"]; !ok {
					return false
				}
				for name, i := range target {
					if _, ok := p.Attributes[name]; !ok || name == "TEXCOORD_0" || i < 0 || i >= len(data) || data[i].kind != "VEC3" || data[i].count != verts {
						return false
					}
				}
			}
		}
	}
	return true
}

func (g *glbWork) movingClip(data []denseAccessor, scene map[int]bool) bool {
	found, moves := false, false
	budget := maxPresentationAvatarAssetBytes
	for _, clip := range g.Animations {
		listening := clip.Name == "Listening"
		if listening && found || len(clip.Channels) == 0 {
			return false
		}
		found = found || listening
		for _, s := range clip.Samplers {
			if !glbIndex(s.Input, len(data)) || !glbIndex(s.Output, len(data)) || !slices.Contains([]string{"", "LINEAR", "STEP"}, s.Interpolation) {
				return false
			}
			in, out := data[*s.Input], data[*s.Output]
			if len(g.Accessors[*s.Input].Min) != 1 || len(g.Accessors[*s.Input].Max) != 1 {
				return false
			}
			if in.kind != "SCALAR" || in.component != 5126 || out.kind != "SCALAR" || out.component != 5126 {
				return false
			}
			budget -= in.count
			if budget < 0 {
				return false
			}
			prev := -1.0
			for i := 0; i < in.count; i++ {
				t := in.number(i, 0)
				if t < 0 || t <= prev {
					return false
				}
				prev = t
			}
		}
		seen := map[int]bool{}
		for _, c := range clip.Channels {
			if !glbIndex(c.Sampler, len(clip.Samplers)) || c.Target.Path != "weights" || !glbIndex(c.Target.Node, len(g.Nodes)) {
				return false
			}
			node := *c.Target.Node
			mesh := g.Nodes[node].Mesh
			if mesh == nil || seen[node] {
				return false
			}
			seen[node] = true
			s := clip.Samplers[*c.Sampler]
			in, out := data[*s.Input], data[*s.Output]
			targetCount := len(g.Meshes[*mesh].Primitives[0].Targets)
			if targetCount == 0 || out.count%targetCount != 0 || out.count/targetCount != in.count {
				return false
			}
			if !listening || moves || !scene[node] {
				continue
			}
			for _, p := range g.Meshes[*mesh].Primitives {
				if moves {
					break
				}
				// Authoring tools retain hidden variant layers. A hidden
				// layer is a legal dependency but cannot establish motion.
				material := g.Materials[*p.Material]
				if factor := material.PBRMetallicRoughness.BaseColorFactor; factor != nil && factor[3] == 0 && (material.AlphaMode == "BLEND" || material.AlphaMode == "MASK") {
					continue
				}
				pos := data[p.Attributes["POSITION"]]
				count := pos.count
				if p.Indices != nil {
					count = data[*p.Indices].count
				}
				for frame := 1; frame < in.count && !moves; frame++ {
					budget -= targetCount
					if budget < 0 {
						return false
					}
					active := make([]int, 0, 4)
					for j := range p.Targets {
						if out.number(j, 0) != 0 || out.number(frame*targetCount+j, 0) != 0 {
							active = append(active, j)
						}
					}
					if len(active) == 0 {
						continue
					}
					// Weighted motion has to reach a drawn triangle. Constant
					// targets or two cancelling weights cannot stand in for it.
					for k := 0; k < count && !moves; k += 3 {
						budget -= 3 * len(active)
						if budget < 0 {
							return false
						}
						var start, end [3][2]float64
						changed := false
						for n := range start {
							vertex := k + n
							if p.Indices != nil {
								vertex = int(data[*p.Indices].number(vertex, 0))
							}
							for axis := 0; axis < 2; axis++ {
								x := pos.number(vertex, axis)
								y := x
								for _, j := range active {
									delta := data[p.Targets[j]["POSITION"]].number(vertex, axis)
									x += delta * out.number(j, 0)
									y += delta * out.number(frame*targetCount+j, 0)
								}
								if math.Abs(x) > math.MaxFloat32 || math.Abs(y) > math.MaxFloat32 {
									return false
								}
								start[n][axis], end[n][axis] = x, y
								changed = changed || math.Abs(x-y) > 1e-8
							}
						}
						moves = changed && (triangleArea(start) > 1e-12 || triangleArea(end) > 1e-12)
					}
				}
			}
		}
	}
	return found && moves
}

func triangleArea(p [3][2]float64) float64 {
	a, b, c := p[0], p[1], p[2]
	return math.Abs((b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]))
}
