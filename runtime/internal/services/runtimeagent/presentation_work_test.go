package runtimeagent

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

func testListeningMotion(body string, angle float32) *presentationTestMaterial {
	bin := make([]byte, 40)
	for i, v := range []float32{0, 1, 0, 0, 0, 1, angle, 0, 0, float32(math.Sqrt(1 - float64(angle*angle)))} {
		binary.LittleEndian.PutUint32(bin[i*4:], math.Float32bits(v))
	}
	return presentationGLBFixture(`{
 "asset":{"version":"2.0","extras":{"bodySha256":"`+body+`","trigger":"listening","end":"return"}},
 "extensionsUsed":["VRMC_vrm_animation"],
 "extensions":{"VRMC_vrm_animation":{"specVersion":"1.0","humanoid":{"humanBones":{
   "hips":{"node":0},"spine":{"node":1},"head":{"node":2},
   "leftUpperLeg":{"node":3},"leftLowerLeg":{"node":4},"leftFoot":{"node":5},
   "rightUpperLeg":{"node":6},"rightLowerLeg":{"node":7},"rightFoot":{"node":8},
   "leftUpperArm":{"node":9},"leftLowerArm":{"node":10},"leftHand":{"node":11},
   "rightUpperArm":{"node":12},"rightLowerArm":{"node":13},"rightHand":{"node":14}}}}},
 "scene":0,"scenes":[{"nodes":[0]}],
 "nodes":[
  {"translation":[0,1,0],"children":[1,3,6]},{"translation":[0,0.25,0],"children":[2,9,12]},{"translation":[0,0.4,0]},
  {"translation":[0.15,0,0],"children":[4]},{"translation":[0,-0.4,0],"children":[5]},{"translation":[0,-0.4,0.05]},
  {"translation":[-0.15,0,0],"children":[7]},{"translation":[0,-0.4,0],"children":[8]},{"translation":[0,-0.4,0.05]},
  {"translation":[0.2,0.25,0],"children":[10]},{"translation":[0.25,0,0],"children":[11]},{"translation":[0.2,0,0]},
  {"translation":[-0.2,0.25,0],"children":[13]},{"translation":[-0.25,0,0],"children":[14]},{"translation":[-0.2,0,0]}],
 "animations":[{"channels":[{"sampler":0,"target":{"node":1,"path":"rotation"}}],"samplers":[{"input":0,"output":1}]}],
 "buffers":[{"byteLength":40}],"bufferViews":[{"buffer":0,"byteLength":8},{"buffer":0,"byteOffset":8,"byteLength":32}],
 "accessors":[{"type":"SCALAR","componentType":5126,"count":2,"bufferView":0,"min":[0],"max":[1]},
 {"type":"VEC4","componentType":5126,"count":2,"bufferView":1}]}`, bin, motionRole, "listening.vrma")
}

func testVRMAChannel(t *testing.T, body, scenario string) *presentationTestMaterial {
	t.Helper()
	source := testListeningMotion(body, .2).Content
	end := 20 + int(binary.LittleEndian.Uint32(source[12:]))
	var doc map[string]any
	if err := json.Unmarshal(source[20:end], &doc); err != nil {
		t.Fatal(err)
	}
	data := source[end+8:]
	ext := doc["extensions"].(map[string]any)["VRMC_vrm_animation"].(map[string]any)
	bones := ext["humanoid"].(map[string]any)["humanBones"].(map[string]any)
	anim := glbObject(doc, "animations", 0)
	channel := glbObject(anim, "channels", 0)
	target := channel["target"].(map[string]any)
	sampler := glbObject(anim, "samplers", 0)
	ref := func(n int) map[string]int { return map[string]int{"node": n} }
	translate := func() {
		target["path"] = "translation"
		glbObject(doc, "accessors", 1)["type"] = "VEC3"
	}
	switch scenario {
	case "step":
		sampler["interpolation"] = "STEP"
	case "hips-rotation-and-translation":
		target["node"] = 0
		anim["channels"] = []any{channel, map[string]any{"sampler": 1, "target": map[string]any{"node": 0, "path": "translation"}}}
		anim["samplers"] = []any{sampler, map[string]int{"input": 0, "output": 2}}
		data = append(data, make([]byte, 24)...)
		glbObject(doc, "buffers", 0)["byteLength"] = len(data)
		doc["bufferViews"] = append(doc["bufferViews"].([]any), map[string]int{"byteOffset": 40, "byteLength": 24, "buffer": 0})
		doc["accessors"] = append(doc["accessors"].([]any), map[string]any{"type": "VEC3", "componentType": 5126, "count": 2, "bufferView": 2})
	case "missing-bone":
		delete(bones, "rightHand")
	case "duplicate-bone":
		bones["neck"] = ref(1)
	case "eye-rotation", "unknown-bone", "optional-bone":
		doc["nodes"] = append(doc["nodes"].([]any), map[string]any{})
		name := map[string]string{"eye-rotation": "leftEye", "unknown-bone": "extra", "optional-bone": "leftThumbMetacarpal"}[scenario]
		glbObject(doc, "nodes", 11)["children"] = []int{15}
		bones[name], target["node"] = ref(15), 15
	case "matrix-target":
		delete(glbObject(doc, "nodes", 1), "translation")
		glbObject(doc, "nodes", 1)["matrix"] = []float64{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, .25, 0, 1}
	case "normalized-float":
		glbObject(doc, "accessors", 1)["normalized"] = true
	case "strided-channel":
		glbObject(doc, "bufferViews", 1)["byteStride"] = 16
	case "duplicate-channel":
		anim["channels"] = []any{channel, channel}
	case "spine-translation":
		translate()
	case "bone-and-look":
		ext["lookAt"] = ref(1)
	case "look", "look-translation":
		delete(ext, "humanoid")
		ext["lookAt"] = ref(1)
		if scenario == "look-translation" {
			translate()
		}
	case "expression", "custom", "expression-rotation", "preset-as-custom", "expression-and-look", "duplicate-expression", "look-preset":
		delete(ext, "humanoid")
		if scenario != "expression-rotation" {
			translate()
		}
		preset := map[string]any{"blink": ref(1)}
		ext["expressions"] = map[string]any{"preset": preset}
		switch scenario {
		case "custom":
			ext["expressions"] = map[string]any{"custom": map[string]any{"smirk": ref(1)}}
		case "preset-as-custom":
			ext["expressions"] = map[string]any{"custom": preset}
		case "duplicate-expression":
			preset["happy"] = ref(1)
		case "expression-and-look":
			ext["lookAt"] = ref(1)
		case "look-preset":
			ext["expressions"] = map[string]any{"preset": map[string]any{"lookLeft": ref(1)}}
		}
	case "zero-quaternion":
		clear(data[8:24])
	case "non-unit":
		binary.LittleEndian.PutUint32(data[20:], math.Float32bits(2))
	case "cubic", "cubic-zero-key", "cubic-single-key":
		sampler["interpolation"] = "CUBICSPLINE"
		glbObject(doc, "accessors", 1)["count"] = 6
		glbObject(doc, "bufferViews", 1)["byteLength"] = 96
		glbObject(doc, "buffers", 0)["byteLength"] = 104
		cubic := make([]byte, 104)
		copy(cubic, data[:8])
		copy(cubic[24:], data[8:24])
		copy(cubic[72:], data[24:40])
		// Tangents can be zero or non-unit. Only the middle element is a rotation.
		binary.LittleEndian.PutUint32(cubic[40:], math.Float32bits(2))
		if scenario == "cubic-zero-key" {
			clear(cubic[72:88])
		} else if scenario == "cubic-single-key" {
			glbObject(doc, "accessors", 0)["count"] = 1
			glbObject(doc, "accessors", 0)["max"] = []int{0}
			glbObject(doc, "accessors", 1)["count"] = 3
		}
		data = cubic
	default:
		t.Fatalf("unknown case %q", scenario)
	}
	docJSON, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return presentationGLBFixture(string(docJSON), data, motionRole, "motion.vrma")
}

func TestPresentationVRMAChannelRoles(t *testing.T) {
	body := testPresentationVRMMaterial()
	for _, name := range []string{"step", "hips-rotation-and-translation", "optional-bone", "look", "expression", "custom", "cubic"} {
		m := testVRMAChannel(t, body.Sha256, name)
		if err := validateWorkGLB(m.Content, true, body.Sha256); err != nil {
			t.Errorf("valid %s: %v", name, err)
		}
	}
	for _, name := range []string{
		"missing-bone", "duplicate-bone", "eye-rotation", "unknown-bone", "matrix-target",
		"duplicate-channel", "spine-translation", "bone-and-look", "look-translation",
		"expression-rotation", "preset-as-custom", "expression-and-look", "duplicate-expression", "look-preset",
		"zero-quaternion", "non-unit", "cubic-zero-key", "cubic-single-key", "normalized-float", "strided-channel",
	} {
		m := testVRMAChannel(t, body.Sha256, name)
		if _, _, err := validatePresentationAssetStructure(m.Role, m.FileName, m.MediaType, m.Content); err == nil {
			t.Errorf("accepted invalid VRMA: %s", name)
		}
	}
}

func TestPresentationWorkAtomicMotionAndRestore(t *testing.T) {
	body := testPresentationVRMMaterial()
	checkWork(t, body, testListeningMotion(body.Sha256, .12), testListeningMotion(body.Sha256, .04))
}

func TestPresentationWorkWithLocalMaterials(t *testing.T) {
	paths := []string{os.Getenv("NIMI_TEST_VRM"), os.Getenv("NIMI_TEST_VRMA_FIRST"), os.Getenv("NIMI_TEST_VRMA_SECOND")}
	if paths[0] == "" {
		t.Skip("provide local VRM and two VRMA inputs")
	}
	var materials []*presentationTestMaterial
	for i, path := range paths {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		m := &presentationTestMaterial{Role: motionRole, FileName: "listening.vrma", MediaType: "model/gltf-binary", Content: b, Sha256: sha256HexBytes(b)}
		if i == 0 {
			m.Role = bodyRole
			m.FileName = "body.vrm"
		}
		materials = append(materials, m)
	}
	checkWork(t, materials[0], materials[1], materials[2])
}

func checkWork(t *testing.T, body, original, changed *presentationTestMaterial) {
	t.Helper()
	svc, account, agent := newLocalAppConfigureTestService(t)
	decision, ctx := localAppConfigureContext(accountservice.LocalAppOperationCommitPresentation, 0x61, account)
	handle := mintLocalAppAgentHandle(decision, agent)
	save := func(rev uint64, patch *runtimev1.AgentPresentationProfilePatch, materials ...*presentationTestMaterial) (*runtimev1.LocalAppAgentPresentationProjection, error) {
		r, err := commitStreamFixture(t, svc, ctx, &presentationCommitFixture{AgentHandle: handle, ExpectedPresentationRevision: rev, Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: patch}, ImportedAssets: materials})
		return r.GetProjection(), err
	}
	format := runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum()
	first, err := save(0, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format}, body, original)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = save(1, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format}, testListeningMotion(sha256HexBytes([]byte("foreign body")), .3)); err == nil {
		t.Fatal("wrong body accepted")
	}
	if _, err = save(1, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format}, testVRMAChannel(t, body.Sha256, "expression-rotation")); err == nil {
		t.Fatal("an expression with a rotation track replaced the active work")
	}
	second, err := save(1, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format}, changed)
	if err != nil {
		t.Fatal(err)
	}
	if first.Profile.WorkRevision != 1 || second.Profile.WorkRevision != 2 || first.Profile.MotionAssetRef == second.Profile.MotionAssetRef || first.Profile.AvatarAssetRef != second.Profile.AvatarAssetRef {
		t.Fatal("motion-only replacement lost work identity")
	}
	third, err := save(2, &runtimev1.AgentPresentationProfilePatch{DefaultVoiceReference: proto.String("preset_voice_id:chosen"), AvatarAutoplay: proto.Bool(true)}, testPresentationBackground(t))
	if err != nil || third.GetPreviousProfile().GetMotionAssetRef() != first.Profile.MotionAssetRef || third.Profile.WorkRevision != 2 || third.Profile.BackgroundAssetRef == "" {
		t.Fatalf("independent setting displaced work: %v", err)
	}
	restore := func(rev uint64, p *runtimev1.AgentPresentationProfile) (*runtimev1.LocalAppAgentPresentationProjection, error) {
		return save(rev, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format, AvatarAssetRef: &p.AvatarAssetRef, MotionAssetRef: &p.MotionAssetRef})
	}
	fourth, err := restore(3, third.PreviousProfile)
	if err != nil || fourth.GetProfile().GetWorkRevision() != 4 || fourth.Profile.DefaultVoiceReference != "preset_voice_id:chosen" || !fourth.Profile.AvatarAutoplay || fourth.Profile.MotionAssetRef != first.Profile.MotionAssetRef || fourth.Profile.BackgroundAssetRef != third.Profile.BackgroundAssetRef {
		t.Fatalf("restore lost work or settings: %v", err)
	}
	for _, statement := range []string{"UPDATE runtime_agent_presentation_material SET asset_role=2", "UPDATE runtime_agent_presentation_material SET asset_role=4,content=x'0102'", "DELETE FROM runtime_agent_presentation_material"} {
		err := svc.backend.WriteTx(context.Background(), func(tx *sql.Tx) error {
			_, err := tx.Exec(statement+" WHERE local_agent_ref=? AND asset_ref=?", agent, second.Profile.MotionAssetRef)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = restore(4, fourth.PreviousProfile); err == nil {
			t.Fatalf("invalid recovery accepted after %s", statement)
		}
	}
	if _, err = save(4, &runtimev1.AgentPresentationProfilePatch{AvatarAutoplay: proto.Bool(false)}); err != nil {
		t.Fatalf("current work lost: %v", err)
	}
}
