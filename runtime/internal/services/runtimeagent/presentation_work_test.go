package runtimeagent

import (
	"context"
	"database/sql"
	"encoding/binary"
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
	return presentationGLBFixture(`{"asset":{"version":"2.0","extras":{"bodySha256":"`+body+`","trigger":"listening","end":"return"}},"extensionsUsed":["VRMC_vrm_animation"],"extensions":{"VRMC_vrm_animation":{"specVersion":"1.0","humanoid":{"humanBones":{"spine":{"node":0}}}}},"nodes":[{}],"animations":[{"channels":[{"sampler":0,"target":{"node":0,"path":"rotation"}}],"samplers":[{"input":0,"output":1}]}],"buffers":[{"byteLength":40}],"bufferViews":[{"buffer":0,"byteLength":8},{"buffer":0,"byteOffset":8,"byteLength":32}],"accessors":[{"type":"SCALAR","componentType":5126,"count":2,"bufferView":0},{"type":"VEC4","componentType":5126,"count":2,"bufferView":1}]}`, bin, motionRole, "listening.vrma")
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
	second, err := save(1, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format}, changed)
	if err != nil {
		t.Fatal(err)
	}
	if first.Profile.WorkRevision != 1 || second.Profile.WorkRevision != 2 || first.Profile.MotionAssetRef == second.Profile.MotionAssetRef || first.Profile.AvatarAssetRef != second.Profile.AvatarAssetRef {
		t.Fatal("motion-only replacement lost work identity")
	}
	third, err := save(2, &runtimev1.AgentPresentationProfilePatch{DefaultVoiceReference: proto.String("preset_voice_id:chosen"), AvatarAutoplay: proto.Bool(true)})
	if err != nil || third.GetPreviousProfile().GetMotionAssetRef() != first.Profile.MotionAssetRef || third.Profile.WorkRevision != 2 {
		t.Fatalf("independent setting displaced work: %v", err)
	}
	restore := func(rev uint64, p *runtimev1.AgentPresentationProfile) (*runtimev1.LocalAppAgentPresentationProjection, error) {
		return save(rev, &runtimev1.AgentPresentationProfilePatch{ContentFormat: format, AvatarAssetRef: &p.AvatarAssetRef, MotionAssetRef: &p.MotionAssetRef})
	}
	fourth, err := restore(3, third.PreviousProfile)
	if err != nil || fourth.GetProfile().GetWorkRevision() != 4 || fourth.Profile.DefaultVoiceReference != "preset_voice_id:chosen" || !fourth.Profile.AvatarAutoplay || fourth.Profile.MotionAssetRef != first.Profile.MotionAssetRef {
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
