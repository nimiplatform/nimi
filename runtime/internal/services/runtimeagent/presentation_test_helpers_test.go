package runtimeagent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

type presentationTestMaterial struct {
	Role                        runtimev1.AgentPresentationAssetRole
	FileName, MediaType, Sha256 string
	Content                     []byte
}

func testPresentationVRMMaterial() *presentationTestMaterial {
	jsonChunk := []byte("{}  ")
	content := make([]byte, 20+len(jsonChunk))
	copy(content[:4], "glTF")
	binary.LittleEndian.PutUint32(content[4:8], 2)
	binary.LittleEndian.PutUint32(content[8:12], uint32(len(content)))
	binary.LittleEndian.PutUint32(content[12:16], uint32(len(jsonChunk)))
	binary.LittleEndian.PutUint32(content[16:20], 0x4e4f534a)
	copy(content[20:], jsonChunk)
	digest := sha256.Sum256(content)
	return &presentationTestMaterial{
		Role:     runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR,
		FileName: "avatar.vrm", MediaType: "model/gltf-binary", Content: content, Sha256: hex.EncodeToString(digest[:]),
	}
}

func TestPresentationOfficialAssetRefIsStableContentAddressedAndScopeIndependent(t *testing.T) {
	t.Parallel()
	material := testPresentationVRMMaterial()
	first, err := validateCompletedPresentationAsset("local-agent:owner-a:agent-a", material.Role, material.FileName, material.MediaType, material.Sha256, material.Content)
	if err != nil {
		t.Fatalf("validate first material: %v", err)
	}
	second, err := validateCompletedPresentationAsset("local-agent:owner-b:agent-b", material.Role, material.FileName, material.MediaType, material.Sha256, material.Content)
	if err != nil {
		t.Fatalf("validate second material: %v", err)
	}
	if first == nil || second == nil || first.ref != second.ref {
		t.Fatalf("content-addressed refs differ: first=%+v second=%+v", first, second)
	}
	if want := "vrm_" + material.Sha256[:12]; first.ref != want {
		t.Fatalf("asset ref = %q, want %q", first.ref, want)
	}
}

func commitTestPresentation(svc *Service, ctx context.Context, requestContext *runtimev1.AgentRequestContext, expectedRevision uint64, mutation agentPresentationMutation) (*runtimev1.LocalAppAgentPresentationProjection, error) {
	// Other presentation tests use synthetic references to exercise profile and voice invariants.
	localAgentRef := requestContext.GetLocalAgentRef()
	backend := runtimev1.AgentPresentationBackendKind_AGENT_PRESENTATION_BACKEND_KIND_VRM
	refs := map[string]runtimev1.AgentPresentationAssetRole{}
	if profile := mutation.profile; profile != nil {
		backend = profile.GetBackendKind()
		refs[profile.GetAvatarAssetRef()] = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR
		refs[profile.GetBackgroundAssetRef()] = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND
	}
	if patch := mutation.patch; patch != nil {
		if patch.BackendKind != nil {
			backend = patch.GetBackendKind()
		}
		if patch.AvatarAssetRef != nil {
			refs[patch.GetAvatarAssetRef()] = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR
		}
		if patch.BackgroundAssetRef != nil {
			refs[patch.GetBackgroundAssetRef()] = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND
		}
	}
	err := svc.backend.WriteTx(context.Background(), func(tx *sql.Tx) error {
		for ref, role := range refs {
			if strings.TrimSpace(ref) == "" {
				continue
			}
			if _, err := tx.Exec(`INSERT OR IGNORE INTO runtime_agent_presentation_asset(asset_ref, local_agent_ref, asset_role, backend_kind, file_name, media_type, sha256, byte_length, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ref, localAgentRef, int32(role), int32(backend), "fixture.vrm", "model/gltf-binary", strings.Repeat("0", 64), 1, []byte{0}, time.Now().UTC().Format(time.RFC3339)); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	identity, err := localAgentIdentityFromContext(requestContext)
	if err != nil {
		return nil, err
	}
	profile, previous, pack, revision, err := svc.commitAgentPresentation(ctx, identity, requestContext.GetAppId(), expectedRevision, mutation)
	if err != nil {
		return nil, err
	}
	return localAppPresentationProjection(profile, previous, pack, revision), nil
}
