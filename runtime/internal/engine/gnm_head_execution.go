package engine

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

var _ localexecution.GNMHeadExecutionHost = (*VisionExecutionHost)(nil)

// Each portrait runs in its own process. No fitted identity or image survives
// into a subsequent invocation on the shared vision lease.
func (h *VisionExecutionHost) ExecuteGNMHead(ctx context.Context, plan *capabilitydriver.GNMHeadPlan, onStart func() error) ([]byte, error) {
	if h == nil || h.manager == nil || plan == nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("head reconstruction requires a vision host and captured plan"))
	}
	payload, err := h.executeGNM(ctx, gnmWorkerPlan{
		expectedConsumer: GNMHeadConsumerID, consumer: plan.ProfileConsumerID, root: plan.ProfileRoot,
		digest: plan.ProfileDigest, bundleDigest: plan.DriverBundleDigest, protocol: plan.DriverProtocol,
		bindings: plan.Bindings, source: plan.Source, script: "worker.py", filename: "head.glb", limit: capabilitydriver.GNMHeadMaxGLBBytes,
		args: []string{strconv.FormatUint(uint64(plan.Width), 10), strconv.FormatUint(uint64(plan.Height), 10),
			plan.GLRPath, plan.GLRMetadataPath, plan.GMRPath, plan.GMRMetadataPath, plan.HeadPath, plan.OpenXRHeadPath},
	}, onStart)
	if err != nil {
		return nil, err
	}
	if err := validateGNMHeadGLB(payload); err != nil {
		return nil, visionOutputError(err)
	}
	return payload, nil
}

// This Worker writes one GLB 2.0 JSON chunk and a single embedded BIN chunk.
// All materials are generated locally and require no textures or external URIs.
func validateGNMHeadGLB(data []byte) error {
	u32 := binary.LittleEndian.Uint32
	if len(data) < 28 || string(data[:4]) != "glTF" || u32(data[4:]) != 2 || u32(data[8:]) != uint32(len(data)) || string(data[16:20]) != "JSON" {
		return fmt.Errorf("invalid reconstructed head GLB header")
	}
	jsonSize := u32(data[12:])
	if jsonSize%4 != 0 || jsonSize > uint32(len(data)-28) {
		return fmt.Errorf("invalid reconstructed head JSON chunk")
	}
	end := 20 + int(jsonSize)
	binSize := u32(data[end:])
	if binSize == 0 || binSize%4 != 0 || binSize != uint32(len(data)-end-8) || string(data[end+4:end+8]) != "BIN\x00" {
		return fmt.Errorf("invalid reconstructed head BIN chunk")
	}
	var doc gnmHeadGLB
	if err := json.Unmarshal(data[20:end], &doc); err != nil {
		return fmt.Errorf("decode reconstructed head metadata: %w", err)
	}
	if doc.Asset.Version != "2.0" || len(doc.Buffers) != 1 || doc.Buffers[0].URI != nil || doc.Buffers[0].ByteLength != binSize ||
		len(doc.Images) != 0 || len(doc.BufferViews) == 0 {
		return fmt.Errorf("reconstructed head requires one self-contained buffer")
	}
	for _, view := range doc.BufferViews {
		if view.Buffer == nil || *view.Buffer != 0 || view.ByteOffset > uint64(binSize) || view.ByteLength == 0 || view.ByteLength > uint64(binSize)-view.ByteOffset {
			return fmt.Errorf("reconstructed head buffer view is out of range")
		}
	}
	return doc.checkRig()
}

// The private worker emits a fixed scene layout and one packed view per
// accessor. Keep the geometry checks in the exporter, where the arrays live.
type gnmHeadGLB struct {
	Asset   struct{ Version string }
	Buffers []struct {
		ByteLength uint32
		URI        json.RawMessage
	}
	Images, Materials []json.RawMessage
	BufferViews       []struct {
		Buffer                 *uint32
		ByteOffset, ByteLength uint64
	}
	Accessors []struct {
		BufferView                       *uint32
		Type                             string
		ComponentType, Count, ByteOffset uint32
	}
	Scene  *uint32
	Scenes []struct{ Nodes []int }
	Nodes  []struct {
		Name        string
		Translation []float32
		Children    []int
		Mesh, Skin  *uint32
	}
	Skins []struct {
		Joints              []int
		InverseBindMatrices *uint32
	}
	Meshes []struct {
		Extras     struct{ TargetNames []string }
		Primitives []struct {
			Attributes        map[string]*uint32
			Indices, Material *uint32
			Targets           []struct{ Position *uint32 }
		}
	}
}

func (doc *gnmHeadGLB) count(ref *uint32, kind string, component uint32, size uint64) uint32 {
	if ref == nil || *ref >= uint32(len(doc.Accessors)) {
		return 0
	}
	a := doc.Accessors[*ref]
	if a.Type != kind || a.ComponentType != component || a.BufferView == nil || *a.BufferView >= uint32(len(doc.BufferViews)) ||
		a.ByteOffset != 0 || uint64(a.Count)*size != doc.BufferViews[*a.BufferView].ByteLength {
		return 0
	}
	return a.Count
}

func (doc *gnmHeadGLB) checkRig() error {
	if doc.Scene == nil || *doc.Scene != 0 || len(doc.Scenes) != 1 || !slices.Equal(doc.Scenes[0].Nodes, []int{0, 4}) ||
		len(doc.Nodes) != 5 || !slices.Equal(doc.Nodes[0].Children, []int{1}) || !slices.Equal(doc.Nodes[1].Children, []int{2, 3}) {
		return fmt.Errorf("incomplete reconstructed head hierarchy")
	}
	for i, name := range []string{"neck", "head", "left_eye", "right_eye"} {
		if doc.Nodes[i].Name != name || len(doc.Nodes[i].Translation) != 3 {
			return fmt.Errorf("invalid reconstructed head joint %q", name)
		}
	}
	face := doc.Nodes[4]
	if face.Mesh == nil || *face.Mesh != 0 || face.Skin == nil || *face.Skin != 0 ||
		len(doc.Skins) != 1 || !slices.Equal(doc.Skins[0].Joints, []int{0, 1, 2, 3}) ||
		doc.count(doc.Skins[0].InverseBindMatrices, "MAT4", 5126, 64) != 4 {
		return fmt.Errorf("invalid reconstructed head skin binding")
	}
	names := capabilitydriver.GNMOpenXRNames()
	if len(doc.Meshes) != 1 || len(doc.Meshes[0].Primitives) == 0 || !slices.Equal(doc.Meshes[0].Extras.TargetNames, names) {
		return fmt.Errorf("invalid reconstructed head mesh or expression names")
	}
	for _, primitive := range doc.Meshes[0].Primitives {
		attrs := primitive.Attributes
		n := doc.count(attrs["POSITION"], "VEC3", 5126, 12)
		if n == 0 || doc.count(attrs["NORMAL"], "VEC3", 5126, 12) != n ||
			doc.count(attrs["JOINTS_0"], "VEC4", 5121, 4) != n || doc.count(attrs["WEIGHTS_0"], "VEC4", 5126, 16) != n ||
			doc.count(primitive.Indices, "SCALAR", 5125, 4) == 0 || primitive.Material == nil || *primitive.Material >= uint32(len(doc.Materials)) ||
			len(primitive.Targets) != len(names) {
			return fmt.Errorf("incomplete reconstructed head primitive")
		}
		for i, target := range primitive.Targets {
			if doc.count(target.Position, "VEC3", 5126, 12) != n {
				return fmt.Errorf("invalid head expression target %q", names[i])
			}
		}
	}
	return nil
}
