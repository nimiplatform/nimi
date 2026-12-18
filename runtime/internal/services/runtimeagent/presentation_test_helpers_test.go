package runtimeagent

import (
	"context"

	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/binary"
	"fmt"
	"image"
	"image/png"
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
	return presentationGLBFixture(fmt.Sprintf(presentationVRMManifest, 36), make([]byte, 36), bodyRole, "avatar.vrm")
}
func presentationGLBFixture(doc string, bin []byte, role runtimev1.AgentPresentationAssetRole, fileName string) *presentationTestMaterial {
	for len(doc)%4 != 0 {
		doc += " "
	}
	n := 20 + len(doc)
	content := make([]byte, n+8+len(bin))
	copy(content, "glTF")
	binary.LittleEndian.PutUint32(content[4:], 2)
	binary.LittleEndian.PutUint32(content[8:], uint32(len(content)))
	binary.LittleEndian.PutUint32(content[12:], uint32(len(doc)))
	copy(content[16:], "JSON")
	copy(content[20:], doc)
	binary.LittleEndian.PutUint32(content[n:], uint32(len(bin)))
	copy(content[n+4:], "BIN\x00")
	copy(content[n+8:], bin)
	return &presentationTestMaterial{Role: role, FileName: fileName, MediaType: "model/gltf-binary", Content: content, Sha256: sha256HexBytes(content)}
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
	backend := runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM
	refs := map[string]runtimev1.AgentPresentationAssetRole{}
	if profile := mutation.profile; profile != nil {
		backend = profile.GetContentFormat()
		refs[profile.GetAvatarAssetRef()] = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR
		refs[profile.GetBackgroundAssetRef()] = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND
	}
	if patch := mutation.patch; patch != nil {
		if patch.ContentFormat != nil {
			backend = patch.GetContentFormat()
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
			m := testPresentationVRMMaterial()
			format := backend
			if format == runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_LIVE2D {
				var buf bytes.Buffer
				w := zip.NewWriter(&buf)
				for path, content := range map[string]string{"rig.model3.json": `{"Version":3,"FileReferences":{"Moc":"rig.moc3","Textures":["rig.png"]}}`, "rig.moc3": "MOC3", "rig.png": "color"} {
					f, err := w.Create(path)
					if err != nil {
						return err
					}
					if _, err = f.Write([]byte(content)); err != nil {
						return err
					}
				}
				if err := w.Close(); err != nil {
					return err
				}
				m.Content = buf.Bytes()
				m.Sha256 = sha256HexBytes(m.Content)
				m.FileName = "rig.zip"
				m.MediaType = "application/zip"
			}
			if role == backgroundRole {
				var buf bytes.Buffer
				if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
					return err
				}
				format = runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_IMAGE
				m.Content = buf.Bytes()
				m.Sha256 = sha256HexBytes(m.Content)
				m.FileName = "background.png"
				m.MediaType = "image/png"
			}
			if _, err := tx.Exec(`INSERT OR IGNORE INTO runtime_agent_presentation_material(asset_ref, local_agent_ref, asset_role, content_format, file_name, media_type, sha256, byte_length, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ref, localAgentRef, int32(role), int32(format), m.FileName, m.MediaType, m.Sha256, len(m.Content), m.Content, time.Now().UTC().Format(time.RFC3339)); err != nil {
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
