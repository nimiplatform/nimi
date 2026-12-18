package runtimeagent

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

func layeredDocument(t *testing.T) (map[string]any, []byte) {
	t.Helper()
	// One UV-mapped triangle, an XY displacement, and two weight keys.
	bin := make([]byte, 120)
	for i, v := range []float32{0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, .2, 0, 0} {
		binary.LittleEndian.PutUint32(bin[4*i:], math.Float32bits(v))
	}
	bin[98] = 1
	bin[100] = 2
	binary.LittleEndian.PutUint32(bin[108:], math.Float32bits(1))
	binary.LittleEndian.PutUint32(bin[116:], math.Float32bits(1))
	pixel := image.NewRGBA(image.Rect(0, 0, 1, 1))
	pixel.SetRGBA(0, 0, color.RGBA{255, 100, 0, 255})
	var texture bytes.Buffer
	if err := png.Encode(&texture, pixel); err != nil {
		t.Fatal(err)
	}
	bin = append(bin, texture.Bytes()...)
	g := map[string]any{}
	if err := json.Unmarshal([]byte(`{
 "asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
 "buffers":[{}],
 "bufferViews":[
 {"buffer":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":24},
 {"buffer":0,"byteOffset":60,"byteLength":36},{"buffer":0,"byteOffset":96,"byteLength":6},
 {"buffer":0,"byteOffset":104,"byteLength":8},{"buffer":0,"byteOffset":112,"byteLength":8},
 {"buffer":0,"byteOffset":120}],
 "accessors":[
 {"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]},
 {"bufferView":1,"componentType":5126,"count":3,"type":"VEC2"},
 {"bufferView":2,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[0.2,0,0]},
 {"bufferView":3,"componentType":5123,"count":3,"type":"SCALAR"},
 {"bufferView":4,"componentType":5126,"count":2,"type":"SCALAR","min":[0],"max":[1]},
 {"bufferView":5,"componentType":5126,"count":2,"type":"SCALAR"}],
 "images":[{"bufferView":6,"mimeType":"image/png"}],"textures":[{"source":0}],
 "materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0}},"alphaMode":"BLEND"}],
 "meshes":[{"primitives":[{"attributes":{"POSITION":0,"TEXCOORD_0":1},"indices":3,"material":0,"targets":[{"POSITION":2}]}]}],
 "animations":[{"name":"Listening","channels":[{"sampler":0,"target":{"node":0,"path":"weights"}}],"samplers":[{"input":4,"output":5,"interpolation":"LINEAR"}]}]
 }`), &g); err != nil {
		t.Fatal(err)
	}
	glbObject(g, "buffers", 0)["byteLength"] = len(bin)
	glbObject(g, "bufferViews", 6)["byteLength"] = texture.Len()
	for len(bin)%4 != 0 {
		bin = append(bin, 0)
	}
	return g, bin
}

func glbObject(g map[string]any, key string, i int) map[string]any {
	return g[key].([]any)[i].(map[string]any)
}
func layeredTestMaterial(t *testing.T, g map[string]any, data []byte) *presentationTestMaterial {
	t.Helper()
	encoded, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	return presentationGLBFixture(string(encoded), data, bodyRole, "work.glb")
}

func TestAnimatedGLBRejectsUnplayableAndUnrelatedMaterials(t *testing.T) {
	valid, bin := layeredDocument(t)
	if err := validateAnimatedGLB(layeredTestMaterial(t, valid, bin).Content); err != nil {
		t.Fatal(err)
	}
	for _, material := range []*presentationTestMaterial{testPresentationVRMMaterial(), testListeningMotion(testPresentationVRMMaterial().Sha256, .12)} {
		if validateAnimatedGLB(material.Content) == nil {
			t.Fatal("VRM or VRMA accepted as a layered character")
		}
	}
	for _, failure := range []string{"external-image", "external-buffer", "wrong-mime", "corrupt-png", "bad-stride", "wrong-texcoord", "wrong-material", "missing-mesh", "dangling-sampler", "missing-target", "bad-weight-layout", "empty-clip", "zero-displacement", "unchanged-weights", "reversed-time", "nonfinite", "bad-indices", "static", "cycle", "offstage", "vrm-extension", "collapsed", "alpha-zero", "zero-scale", "missing-range"} {
		t.Run(failure, func(t *testing.T) {
			doc, data := layeredDocument(t)
			object := func(key string, i int) map[string]any { return glbObject(doc, key, i) }
			primitive := glbObject(object("meshes", 0), "primitives", 0)
			switch failure {
			case "external-image":
				object("images", 0)["uri"] = "file:///forbidden"
			case "external-buffer":
				object("buffers", 0)["uri"] = "https://example.invalid/untrusted"
			case "wrong-mime":
				object("images", 0)["mimeType"] = "image/jpeg"
			case "corrupt-png":
				data[135] ^= 0xff
			case "bad-stride":
				object("bufferViews", 0)["byteStride"] = 16
			case "wrong-texcoord":
				primitive["attributes"].(map[string]any)["TEXCOORD_0"] = 3
			case "wrong-material":
				primitive["material"] = 8
			case "missing-mesh":
				delete(object("nodes", 0), "mesh")
			case "dangling-sampler":
				object("textures", 0)["sampler"] = 8
			case "missing-target":
				glbObject(primitive, "targets", 0)["POSITION"] = 88
			case "bad-weight-layout":
				object("accessors", 5)["count"] = 1
			case "empty-clip":
				object("animations", 0)["name"] = "Idle"
			case "zero-displacement":
				clear(data[60:96])
			case "unchanged-weights":
				clear(data[112:120])
			case "reversed-time":
				binary.LittleEndian.PutUint32(data[104:], math.Float32bits(4))
			case "nonfinite":
				binary.LittleEndian.PutUint32(data[0:], math.Float32bits(float32(math.Inf(1))))
			case "bad-indices":
				data[98] = 5
			case "collapsed":
				clear(data[96:102])
			case "alpha-zero":
				object("materials", 0)["pbrMetallicRoughness"].(map[string]any)["baseColorFactor"] = []int{1, 1, 1, 0}
			case "zero-scale":
				object("nodes", 0)["scale"] = []int{0, 0, 0}
			case "missing-range":
				delete(object("accessors", 0), "min")
			case "static":
				delete(doc, "animations")
			case "cycle":
				object("nodes", 0)["children"] = []int{0}
			case "offstage":
				object("scenes", 0)["nodes"] = []int{}
			case "vrm-extension":
				doc["extensions"] = map[string]any{"VRMC_vrm": map[string]any{}}
			}
			material := layeredTestMaterial(t, doc, data)
			if _, _, err := validatePresentationAssetStructure(bodyRole, material.FileName, material.MediaType, material.Content); err == nil {
				t.Fatal("invalid GLB accepted")
			}
		})
	}
}

func TestAnimatedGLBWorkRoundTrip(t *testing.T) {
	doc, data := layeredDocument(t)
	materials := []*presentationTestMaterial{layeredTestMaterial(t, doc, data)}
	for _, file := range filepath.SplitList(os.Getenv("NIMI_TEST_ANIMATED_GLB")) {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		materials = append(materials, &presentationTestMaterial{Role: bodyRole, FileName: filepath.Base(file), MediaType: "model/gltf-binary", Content: raw, Sha256: sha256HexBytes(raw)})
	}
	s := newRuntimeAgentServiceForPublicChatTest(t)
	user, agent := "user-1", testRuntimeAgentLocalRef("agent-alpha")
	anchor := openPublicChatTestAnchor(t, s, "agent-alpha", "desktop.app", user)
	display := newDisplayFixture(t, s, anchor)
	display.inventory[0].View.Formats = []string{"glb"}
	dec, ctx := localAppConfigureContext(account.LocalAppOperationPresentationSnapshot, 0x61, user)
	_, writeCtx := localAppConfigureContext(account.LocalAppOperationCommitPresentation, 0x61, user)
	handle := mintLocalAppAgentHandle(dec, agent)
	var previous *runtimev1.AgentPresentationProfile
	for i, m := range materials {
		current := recoveryCommit(t, s, agent, uint64(i), &runtimev1.AgentPresentationProfilePatch{ContentFormat: glbFormat.Enum()}, m)
		if current.ContentFormat != glbFormat || current.MotionAssetRef != "" || current.WorkRevision != uint64(i+1) {
			t.Fatal("GLB not represented as a whole work")
		}
		read, err := readStreamFixture(t, s, ctx, &runtimev1.GetAgentPresentationAssetRequest{AgentHandle: handle, AssetRef: current.AvatarAssetRef})
		if err != nil || read.ContentFormat != glbFormat || !bytes.Equal(read.content, m.Content) {
			t.Fatalf("GLB read failed: %v", err)
		}
		if rejected := display.send(t, "prepare", "other", "", nil); rejected.State != "unsupported" || rejected.RequestId != "" {
			t.Fatal("receiver without GLB obtained a display request")
		}
		delivery := display.show(t, "first")
		if delivery.Format != "glb" || delivery.Revision != current.WorkRevision || delivery.HasMotion {
			t.Fatal("lost the single-file work identity")
		}
		var delivered []byte
		for len(delivered) < len(m.Content) {
			chunk, err := s.ReceiveLocalAppDisplay(display.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", DisplayId: display.id, Material: "body", Offset: uint32(len(delivered))})
			if err != nil || len(chunk.GetData()) == 0 || len(chunk.GetData()) > presentationAssetStreamChunkBytes || int(chunk.GetTotal()) != len(m.Content) {
				t.Fatal("incomplete display chunk", err)
			}
			delivered = append(delivered, chunk.Data...)
		}
		if !bytes.Equal(delivered, m.Content) {
			t.Fatal("display received a different work")
		}
		if _, err := s.ReceiveLocalAppDisplay(display.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", DisplayId: display.id, Material: "motion"}); err == nil {
			t.Fatal("unexpected motion attachment")
		}
		display.receive(t, "release")
		t.Logf("verified GLB %d bytes %s", len(m.Content), m.Sha256)
		if i == len(materials)-1 {
			patch := &runtimev1.AgentPresentationProfilePatch{MotionAssetRef: proto.String("vrma_unrelated")}
			if _, err = commitStreamFixture(t, s, writeCtx, &presentationCommitFixture{AgentHandle: handle, ExpectedPresentationRevision: current.Revision, Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: patch}}); err == nil {
				t.Fatal("attached a separate animation to GLB")
			}
			if previous != nil {
				restored := recoveryCommit(t, s, agent, current.Revision, &runtimev1.AgentPresentationProfilePatch{ContentFormat: glbFormat.Enum(), AvatarAssetRef: &previous.AvatarAssetRef})
				if restored.AvatarAssetRef != previous.AvatarAssetRef || restored.WorkRevision <= current.WorkRevision {
					t.Fatal("restore did not replace work")
				}
			}
		}
		previous = current
	}
}
