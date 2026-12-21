package runtimeagent

import (
	"bytes"
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// The 0.3.0 Beta schema uses backend_kind. Numeric values cannot be
// interpreted as current content_format values.
func seedBetaAppearance(t *testing.T, s *Service, refs ...string) *presentationTestMaterial {
	t.Helper()
	recoveryExec(t, s, `CREATE TABLE runtime_agent_presentation_asset (
		asset_ref TEXT NOT NULL, local_agent_ref TEXT NOT NULL, asset_role INTEGER NOT NULL,
		backend_kind INTEGER NOT NULL, file_name TEXT NOT NULL, media_type TEXT NOT NULL,
		sha256 TEXT NOT NULL, byte_length INTEGER NOT NULL, content BLOB NOT NULL,
		created_at TEXT NOT NULL, PRIMARY KEY(local_agent_ref, asset_ref))`)
	body := testPresentationVRMMaterial()
	for _, ref := range refs {
		recoveryExec(t, s, `INSERT INTO runtime_agent_presentation_asset VALUES(?,?,1,1,?,?,?,?,?,?)`,
			"vrm_"+body.Sha256[:12], ref, body.FileName, body.MediaType, body.Sha256, len(body.Content), body.Content, "2026-12-01T00:00:00Z")
	}
	return body
}

func checkBetaAppearance(t *testing.T, db *sql.DB, ref string, want []byte) {
	t.Helper()
	var got []byte
	err := db.QueryRow(`SELECT content FROM runtime_agent_presentation_asset WHERE local_agent_ref=?`, ref).Scan(&got)
	if want == nil && err == sql.ErrNoRows {
		return
	}
	if want == nil || err != nil || !bytes.Equal(got, want) {
		t.Fatalf("Beta material for %s: got %d bytes, want %d, err=%v", ref, len(got), len(want), err)
	}
}

func TestBetaAppearancePreservedAcrossRestartAndAuthorizedReimport(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	first, closeFirst := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	alpha := testRuntimeAgentLocalRef("agent-alpha")
	beta := materializeAccountTerminationAgent(t, first, "user-1", "healthy").LocalAgentRef
	other := materializeAccountTerminationAgent(t, first, "another-user", "damaged").LocalAgentRef
	body := seedBetaAppearance(t, first, alpha, other, "unknown-owner")
	const legacyProfile = `UPDATE runtime_local_agent SET agent_json=json_set(agent_json,
		'$.presentationProfileRevision','1','$.presentationProfile',
		json_object('backendKind','AGENT_PRESENTATION_BACKEND_KIND_VRM','avatarAssetRef',?,'revision','1'))
		WHERE local_agent_ref=?`
	legacyRef := "vrm_" + body.Sha256[:12]
	recoveryExec(t, first, `UPDATE runtime_agent_presentation_asset SET content=x'0123' WHERE local_agent_ref=?`, other)
	selectBody := &runtimev1.AgentPresentationProfilePatch{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum()}
	recoveryCommit(t, first, beta, 0, selectBody, body)
	recoveryExec(t, first, legacyProfile, legacyRef, alpha)
	recoveryExec(t, first, legacyProfile, legacyRef, other)
	closeFirst()

	reopened, closeSecond := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	defer closeSecond()
	if !reopened.isDisplayWorkDamaged(alpha) || !reopened.isDisplayWorkDamaged(other) || reopened.isDisplayWorkDamaged(beta) {
		t.Fatal("unsupported Beta selections must stay isolated from the healthy work")
	}
	if _, found, err := reopened.presentationAssetByRef(t.Context(), alpha, legacyRef); err != nil || found {
		t.Fatalf("Beta bytes treated as a current work: found=%v err=%v", found, err)
	}
	checkBetaAppearance(t, reopened.backend.DB(), alpha, body.Content)
	repaired := recoveryCommit(t, reopened, alpha, 1, selectBody, body)
	if repaired.WorkRevision != 2 || reopened.isDisplayWorkDamaged(alpha) {
		t.Fatal("explicit import did not restore an independently verified work")
	}
	checkBetaAppearance(t, reopened.backend.DB(), alpha, body.Content)
	checkBetaAppearance(t, reopened.backend.DB(), other, []byte{1, 35})
	checkBetaAppearance(t, reopened.backend.DB(), "unknown-owner", body.Content)
}

func TestBetaAppearanceDeletionIncludesManagedRecoveryCopies(t *testing.T) {
	for _, accountDeletion := range []bool{false, true} {
		name := "agent"
		if accountDeletion {
			name = "account"
		}
		t.Run(name, func(t *testing.T) {
			s, _ := newRuntimeAgentHardDeleteTestService(t)
			target := materializeAccountTerminationAgent(t, s, "owner-a", "first").LocalAgentRef
			second := materializeAccountTerminationAgent(t, s, "owner-a", "second").LocalAgentRef
			other := materializeAccountTerminationAgent(t, s, "owner-b", "other").LocalAgentRef
			body := seedBetaAppearance(t, s, target, second, other, "unknown-owner")
			recoveryExec(t, s, `INSERT INTO runtime_agent_presentation_material
				SELECT asset_ref, local_agent_ref, asset_role, 1, file_name, media_type, sha256, byte_length, content, created_at
				FROM runtime_agent_presentation_asset`)
			recoveryExec(t, s, `UPDATE runtime_agent_presentation_asset SET content=x'0123' WHERE local_agent_ref=?`, target)
			backup, err := s.backend.BackupNow(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if accountDeletion {
				err = s.ConsumeRealmAccountDeletedResult(t.Context(), observedRealmAccountDeletedResult(t, "owner-a", "delete-owner", time.Now().UTC()))
			} else {
				_, err = s.TerminateAgent(t.Context(), &runtimev1.TerminateAgentRequest{Context: testLocalAgentContext("owner-a", "first")})
			}
			if err != nil {
				t.Fatal(err)
			}
			copyDB, err := sql.Open("sqlite", backup)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = copyDB.Close() }()
			for _, db := range []*sql.DB{s.backend.DB(), copyDB} {
				checkBetaAppearance(t, db, target, nil)
				if accountDeletion {
					checkBetaAppearance(t, db, second, nil)
				} else {
					checkBetaAppearance(t, db, second, body.Content)
				}
				checkBetaAppearance(t, db, other, body.Content)
				checkBetaAppearance(t, db, "unknown-owner", body.Content)
				var count int
				if err := db.QueryRow(`SELECT count(*) FROM runtime_agent_presentation_material WHERE local_agent_ref=?`, target).Scan(&count); err != nil || count != 0 {
					t.Fatalf("current material retained after termination: count=%d err=%v", count, err)
				}
			}
		})
	}
}

func TestBetaAppearanceUnknownRecoveryOwnerBlocksDeletion(t *testing.T) {
	s, _ := newRuntimeAgentHardDeleteTestService(t)
	target := materializeAccountTerminationAgent(t, s, "owner-a", "target").LocalAgentRef
	body := seedBetaAppearance(t, s, target)
	backup, err := s.backend.BackupNow(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", backup)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`UPDATE runtime_local_agent SET agent_json=json_set(agent_json,'$.ownerUserId','other') WHERE local_agent_ref=?`, target); err != nil {
		t.Fatal(err)
	}
	req := &runtimev1.TerminateAgentRequest{Context: testLocalAgentContext("owner-a", "target")}
	if _, err := s.TerminateAgent(context.Background(), req); err == nil || !s.agentDurableTerminationFenced(target) {
		t.Fatal("deletion reported success with an ambiguous recovery copy")
	}
	checkBetaAppearance(t, db, target, body.Content)
	checkBetaAppearance(t, s.backend.DB(), target, body.Content)
}

func TestBetaAppearanceCleanupResumesFromPendingAccountChild(t *testing.T) {
	s, _ := newRuntimeAgentHardDeleteTestService(t)
	target := materializeAccountTerminationAgent(t, s, "owner-a", "first").LocalAgentRef
	deletion := observedRealmAccountDeletedResult(t, "owner-a", "delete-owner", time.Now().UTC())
	op, err := s.custodyObservedRealmAccountDeletedResult(t.Context(), deletion)
	if err != nil {
		t.Fatal(err)
	}
	items, err := s.listPendingRealmAccountTerminationItems(t.Context(), op)
	if err != nil || len(items) != 1 {
		t.Fatalf("pending items = %v, err = %v", items, err)
	}
	if _, err := s.terminateRealmAccountOwnedAgent(t.Context(), items[0]); err != nil {
		t.Fatal(err)
	}
	// Earlier code could remove the Agent row while retaining the Beta bytes
	// and leave the child pending until the next startup.
	body := seedBetaAppearance(t, s, target, "unknown-owner")
	if err := s.resumeRealmAccountTerminations(t.Context()); err != nil {
		t.Fatal(err)
	}
	checkBetaAppearance(t, s.backend.DB(), target, nil)
	checkBetaAppearance(t, s.backend.DB(), "unknown-owner", body.Content)
}
