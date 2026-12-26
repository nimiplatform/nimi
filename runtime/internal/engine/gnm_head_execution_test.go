package engine

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestGNMHeadProfileBindsOnlyWindowsCPUAndEmbeddedFitter(t *testing.T) {
	for _, platform := range []struct{ tuple, plane string }{{"windows/amd64", "cuda"}, {"darwin/arm64", "cpu"}, {"linux/amd64", "cpu"}} {
		if _, err := ResolvePythonDependencyProfileIdentity(GNMHeadConsumerID, platform.tuple, platform.plane); err == nil {
			t.Fatalf("accepted unsupported profile %+v", platform)
		}
	}
	id, err := ResolvePythonDependencyProfileIdentity(GNMHeadConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	if id.TorchVersion != "" || id.TorchWheelIndex != "" || id.CUDAABI != "" || id.DriverProtocol != capabilitydriver.GNMHeadProtocol || id.DriverBundleDigest == "" || id.PackageSource != "pypi=https://pypi.org/simple" {
		t.Fatalf("unexpected CPU profile: %+v", id)
	}
	imports, err := pythonDependencyProfileImportProbes(GNMHeadConsumerID, id)
	if err != nil || !slices.Contains(imports, "worker") || slices.Contains(imports, "torch") {
		t.Fatalf("invalid probes: %v, %v", imports, err)
	}
	root := filepath.Join(t.TempDir(), id.ProfileDigest)
	if err := writePythonDependencyProfileInputs(filepath.Join(root, pythonDependencyProfileInputDir), id); err != nil {
		t.Fatal(err)
	}
	if err := materializePythonPipelineServerScript(root, GNMHeadConsumerID); err != nil {
		t.Fatal(err)
	}
	if err := VerifyPythonDependencyProfileStaticContent(root, GNMHeadConsumerID, id); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "vision_server.py")); !os.IsNotExist(err) {
		t.Fatalf("unexpected Locate server: %v", err)
	}
	group := filepath.Join(root, "gnm", "prediction", "data", "fitter", "vertex_groups", "eyelid_keepabove.npz")
	if err := os.Chmod(group, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(group, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := VerifyPythonDependencyProfileStaticContent(root, GNMHeadConsumerID, id); err == nil {
		t.Fatal("accepted modified fitter group")
	}
}

func TestGNMHeadSkippedBeforeStartingCanceledInvocation(t *testing.T) {
	host := NewVisionExecutionHost(&Manager{})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := host.ExecuteGNMHead(ctx, &capabilitydriver.GNMHeadPlan{}, func() error {
		t.Fatal("canceled request entered worker")
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled request returned %v", err)
	}
}

func TestGNMHeadGLBRejectsPartialOrExternalOutput(t *testing.T) {
	// A small skinned quad with one vertex per joint and named morph targets.
	type object = map[string]any
	var bin bytes.Buffer
	var views, accessors []object
	add := func(kind string, component, count int, values any) int {
		start := bin.Len()
		if err := binary.Write(&bin, binary.LittleEndian, values); err != nil {
			t.Fatal(err)
		}
		accessors = append(accessors, object{"bufferView": len(views), "componentType": component, "count": count, "type": kind})
		views = append(views, object{"buffer": 0, "byteOffset": start, "byteLength": bin.Len() - start})
		return len(accessors) - 1
	}
	nodes := []object{
		{"name": "neck", "translation": []float32{0, 0, 0}, "children": []int{1}},
		{"name": "head", "translation": []float32{0, 0.1, 0}, "children": []int{2, 3}},
		{"name": "left_eye", "translation": []float32{0.03, 0.05, 0}},
		{"name": "right_eye", "translation": []float32{-0.03, 0.05, 0}},
		{"name": "face", "mesh": 0, "skin": 0},
	}
	var inverse [4][16]float32
	for i, pivot := range [][2]float32{{0, 0}, {0, 0.1}, {0.03, 0.15}, {-0.03, 0.15}} {
		inverse[i] = [16]float32{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -pivot[0], -pivot[1], 0, 1}
	}
	skin := object{"joints": []int{0, 1, 2, 3}, "skeleton": 0, "inverseBindMatrices": add("MAT4", 5126, 4, inverse)}
	pos := add("VEC3", 5126, 4, []float32{-0.03, 0, 0, 0.03, 0, 0, 0.03, 0.15, 0, -0.03, 0.15, 0})
	accessors[pos]["min"], accessors[pos]["max"] = []float32{-0.03, 0, 0}, []float32{0.03, 0.15, 0}
	attrs := object{
		"POSITION": pos, "NORMAL": add("VEC3", 5126, 4, []float32{0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1}),
		"JOINTS_0":  add("VEC4", 5121, 4, []byte{0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0}),
		"WEIGHTS_0": add("VEC4", 5126, 4, []float32{1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0}),
	}
	names := capabilitydriver.GNMOpenXRNames()
	targets := make([]object, len(names))
	for i := range names {
		dy := float32(i+1) * 0.0001
		ref := add("VEC3", 5126, 4, []float32{0, 0, 0, 0, dy, 0, 0, 0, 0, 0, 0, 0})
		accessors[ref]["min"], accessors[ref]["max"] = []float32{0, 0, 0}, []float32{0, dy, 0}
		targets[i] = object{"POSITION": ref}
	}
	primitive := object{"attributes": attrs, "indices": add("SCALAR", 5125, 6, []uint32{0, 1, 2, 0, 2, 3}), "material": 0, "targets": targets}
	buf := object{"byteLength": bin.Len()}
	doc := object{
		"asset": object{"version": "2.0"}, "scene": 0, "scenes": []object{{"nodes": []int{0, 4}}}, "nodes": nodes,
		"buffers": []object{buf}, "bufferViews": views, "accessors": accessors, "skins": []object{skin}, "materials": []object{{"name": "skin"}},
		"meshes": []object{{"extras": object{"targetNames": names}, "primitives": []object{primitive}}},
	}
	encode := func() []byte {
		meta, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		meta = append(meta, bytes.Repeat([]byte(" "), (-len(meta))&3)...)
		var glb bytes.Buffer
		put := func(n int) { glb.Write(binary.LittleEndian.AppendUint32(nil, uint32(n))) }
		glb.WriteString("glTF")
		put(2)
		put(28 + len(meta) + bin.Len())
		put(len(meta))
		glb.WriteString("JSON")
		glb.Write(meta)
		put(bin.Len())
		glb.WriteString("BIN\x00")
		glb.Write(bin.Bytes())
		return glb.Bytes()
	}
	data := encode()
	if err := validateGNMHeadGLB(data); err != nil {
		t.Fatal(err)
	}
	for _, size := range []int{0, 12, 27, len(data) - 1} {
		if err := validateGNMHeadGLB(data[:size]); err == nil {
			t.Fatalf("accepted truncated GLB (%d bytes)", size)
		}
	}
	reject := func(parent object, key string, value any) {
		t.Helper()
		old, had := parent[key]
		if value == nil {
			delete(parent, key)
		} else {
			parent[key] = value
		}
		if err := validateGNMHeadGLB(encode()); err == nil {
			t.Fatalf("accepted %s=%v", key, value)
		}
		if had {
			parent[key] = old
		} else {
			delete(parent, key)
		}
	}
	reject(buf, "uri", "external.bin")
	reject(doc, "images", []object{{"uri": "texture.png"}})
	reject(views[len(views)-1], "byteOffset", bin.Len())
	reject(doc, "nodes", nil)
	reject(nodes[1], "children", []int{2})
	reject(nodes[2], "name", "other")
	reject(nodes[4], "skin", nil)
	reject(skin, "joints", []int{0, 1, 2, 4})
	reject(skin, "inverseBindMatrices", nil)
	reject(accessors[0], "bufferView", len(views))
	reject(accessors[pos], "count", 5)
	reject(attrs, "WEIGHTS_0", nil)
	reject(attrs, "JOINTS_0", pos)
	reject(primitive, "material", nil)
	reject(primitive, "targets", targets[:67])
	reject(targets[0], "POSITION", nil)
	reject(targets[1], "POSITION", len(accessors))
	names[0] = "expression-0"
	if err := validateGNMHeadGLB(encode()); err == nil {
		t.Fatal("accepted nonstandard expression name")
	}
}
