package runtimeagent

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

func recoveryCommit(t *testing.T, s *Service, ref string, revision uint64, patch *runtimev1.AgentPresentationProfilePatch, materials ...*presentationTestMaterial) *runtimev1.AgentPresentationProfile {
	t.Helper()
	decision, ctx := localAppConfigureContext(account.LocalAppOperationCommitPresentation, 0x61, "user-1")
	saved, err := commitStreamFixture(t, s, ctx, &presentationCommitFixture{
		AgentHandle: mintLocalAppAgentHandle(decision, ref), ExpectedPresentationRevision: revision,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: patch}, ImportedAssets: materials,
	})
	if err != nil {
		t.Fatal(err)
	}
	return saved.Projection.Profile
}

func recoveryExec(t *testing.T, s *Service, stmt string, args ...any) {
	t.Helper()
	if err := s.backend.WriteTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(stmt, args...)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPresentationRecoveryRestartsAndRepairsOnlyAffectedWork(t *testing.T) {
	for _, tc := range []struct {
		name, operation string
		previous        bool
	}{
		{"missing body", "DELETE FROM runtime_agent_presentation_material", false},
		{"damaged bytes", "UPDATE runtime_agent_presentation_material SET content=x'0123'", false},
		{"wrong role", "UPDATE runtime_agent_presentation_material SET asset_role=2", false},
		{"bad metadata", "UPDATE runtime_agent_presentation_material SET byte_length='invalid'", false},
		{"missing previous motion", "DELETE FROM runtime_agent_presentation_material", true},
		{"damaged previous motion", "UPDATE runtime_agent_presentation_material SET content=x'0123'", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			s, closeFirst := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
			alpha := testRuntimeAgentLocalRef("agent-alpha")
			beta := testRuntimeAgentLocalRef("agent-beta")
			if _, err := materializeRealmSourceTestAgent(t, s, context.Background(), &realmSourceTestAgentInput{Context: testRuntimeAgentIdentityContext("agent-beta")}); err != nil {
				t.Fatal(err)
			}
			body := testPresentationVRMMaterial()
			firstMotion := testListeningMotion(body.Sha256, .08)
			secondMotion := testListeningMotion(body.Sha256, .02)
			selectBody := &runtimev1.AgentPresentationProfilePatch{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum()}
			first := recoveryCommit(t, s, alpha, 0, selectBody, body, firstMotion)
			second := recoveryCommit(t, s, alpha, 1, selectBody, secondMotion)
			recoveryCommit(t, s, beta, 0, selectBody, body)
			anchor := openPublicChatTestAnchor(t, s, "agent-alpha", "desktop.app", "user-1")
			recoveryExec(t, s, `INSERT INTO runtime_agent_presentation_material SELECT asset_ref,'unknown-owner',asset_role,content_format,file_name,media_type,sha256,byte_length,content,created_at FROM runtime_agent_presentation_material WHERE local_agent_ref=? AND asset_ref=?`, alpha, first.AvatarAssetRef)
			target := first.AvatarAssetRef
			if tc.previous {
				target = first.MotionAssetRef
			}
			recoveryExec(t, s, tc.operation+" WHERE local_agent_ref=? AND asset_ref=?", alpha, target)
			closeFirst()
			r, closeSecond := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
			defer closeSecond()
			if r.isDisplayWorkDamaged(beta) || r.isDisplayWorkDamaged(alpha) == tc.previous {
				t.Fatal("damage crossed the work or Agent boundary")
			}
			if got := openPublicChatTestAnchor(t, r, "agent-alpha", "desktop.app", "user-1"); got != anchor {
				t.Fatal("conversation identity changed")
			}
			if _, ok, err := r.presentationAssetByRef(context.Background(), "unknown-owner", first.AvatarAssetRef); err != nil || !ok {
				t.Fatal("unattributed row was deleted", err)
			}
			dec, ctx := localAppConfigureContext(account.LocalAppOperationPresentationSnapshot, 0x61, "user-1")
			read := func(owner string) error {
				_, err := readStreamFixture(t, r, ctx, &runtimev1.GetAgentPresentationAssetRequest{AgentHandle: mintLocalAppAgentHandle(dec, owner), AssetRef: first.AvatarAssetRef})
				return err
			}
			if err := read(beta); err != nil {
				t.Fatal("second Agent unavailable", err)
			}
			if tc.previous {
				if err := read(alpha); err != nil {
					t.Fatal("valid current work hidden", err)
				}
				a, err := r.agentByID(alpha)
				if err != nil || a.Agent.GetPreviousPresentationProfile() != nil || a.Agent.GetPresentationProfile().GetMotionAssetRef() != second.MotionAssetRef {
					t.Fatal("invalid previous work survived", err)
				}
				return
			}
			if err := read(alpha); err == nil {
				t.Fatal("damaged body delivered")
			}
			fixed := recoveryCommit(t, r, alpha, 2, selectBody, body, secondMotion)
			if fixed.WorkRevision != 3 || r.isDisplayWorkDamaged(alpha) {
				t.Fatal("explicit reimport did not repair damaged work")
			}
			if err := read(alpha); err != nil {
				t.Fatal("repaired work unavailable", err)
			}
			if tc.name == "damaged bytes" {
				var raw []byte
				if err := r.backend.DB().QueryRow(`SELECT content FROM runtime_agent_presentation_material WHERE local_agent_ref=? AND asset_ref LIKE '#damaged/%'`, alpha).Scan(&raw); err != nil || !bytes.Equal(raw, []byte{1, 35}) {
					t.Fatal("damaged bytes were overwritten", err)
				}
			}
		})
	}
}

func TestPresentationRecoveryPreservesMalformedProfileAcrossOrdinaryWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	first, closeFirst := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	alpha := testRuntimeAgentLocalRef("agent-alpha")
	body := testPresentationVRMMaterial()
	selectBody := &runtimev1.AgentPresentationProfilePatch{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum(), DefaultVoiceReference: proto.String("preset_voice_id:chosen")}
	recoveryCommit(t, first, alpha, 0, selectBody, body)
	if _, err := materializeRealmSourceTestAgent(t, first, t.Context(), &realmSourceTestAgentInput{Context: testRuntimeAgentIdentityContext("agent-beta")}); err != nil {
		t.Fatal(err)
	}
	beta := testRuntimeAgentLocalRef("agent-beta")
	doc, bin := layeredDocument(t)
	layered := layeredTestMaterial(t, doc, bin)
	recoveryCommit(t, first, beta, 0, &runtimev1.AgentPresentationProfilePatch{ContentFormat: glbFormat.Enum()}, layered)
	recoveryExec(t, first, `UPDATE runtime_local_agent SET agent_json=json_set(agent_json,'$.presentationProfile.avatarAssetRef',json('{"damaged":true}'),'$.previousPresentationProfile',json('["bad"]')) WHERE local_agent_ref=?`, alpha)
	closeFirst()

	s, closeSecond := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	if !s.isDisplayWorkDamaged(alpha) {
		t.Fatal("broken profile interpreted as no selection")
	}
	entry, err := s.agentByID(alpha)
	if err != nil || entry.Agent.GetPresentationProfile().GetDefaultVoiceReference() != "preset_voice_id:chosen" || entry.Agent.GetPresentationProfile().GetAvatarAssetRef() != "" {
		t.Fatal("independent settings unavailable", err)
	}
	if err = s.updateAgent(entry); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	err = s.saveStateLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if err = s.backend.WriteTx(context.Background(), func(tx *sql.Tx) error {
		got, err := appActivityAgentTx(context.Background(), tx, "user-1", alpha)
		if err != nil {
			return err
		}
		if got.GetLocalAgentRef() != alpha {
			t.Error("activity owner lost the Agent")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	anchor := openPublicChatTestAnchor(t, s, "agent-alpha", "desktop.app", "user-1")
	display := newDisplayFixture(t, s, anchor)
	if decision := display.send(t, "prepare", "first", "", nil); decision.State != "invalid-work" || decision.RequestId != "" {
		t.Fatalf("damaged profile fell through to the receiver's self-drawn format: %v", decision)
	}
	showBeta := func(svc *Service, source *displayFixture) *displayFixture {
		t.Helper()
		other := *source
		other.anchor = openPublicChatTestAnchor(t, svc, "agent-beta", "desktop.app", "user-1")
		sender, _ := account.AuthorizedLocalAppDecisionFromContext(other.source)
		other.handle = mintLocalAppAgentHandle(sender, beta)
		other.inventory[1].View.Formats = []string{"glb"}
		if delivered := other.show(t, "other"); delivered.Format != "glb" {
			t.Fatal("healthy partner lost its selected work")
		}
		return &other
	}
	readBody := func(svc *Service, ctx context.Context, id string, want []byte) {
		t.Helper()
		out, err := authorizedAgentFixtureClient(t, svc, ctx).ReceiveLocalAppDisplay(t.Context(),
			&runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", DisplayId: id, Material: "body"})
		if want == nil {
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED || out != nil {
				t.Fatalf("foreign or expired display read: %v", err)
			}
		} else if err != nil || !bytes.Equal(out.GetData(), want) {
			t.Fatalf("display material changed: %v", err)
		}
	}
	healthy := showBeta(s, display)
	readBody(s, healthy.receiver, healthy.id, layered.Content)
	capture := newPublicChatEmitCapture()
	s.SetPublicChatAppEmitter(capture.emit)
	s.SetPublicChatTurnExecutor(stubPublicChatTurnExecutor{stream: func(_ context.Context, _ *PublicChatTurnExecutionRequest, emit func(*runtimev1.StreamScenarioEvent) error) error {
		for _, event := range []*runtimev1.StreamScenarioEvent{
			{EventType: runtimev1.StreamEventType_STREAM_EVENT_STARTED, TraceId: "recovery", Payload: &runtimev1.StreamScenarioEvent_Started{Started: &runtimev1.ScenarioStreamStarted{ModelResolved: "fixture", RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL}}},
			{EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA, TraceId: "recovery", Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: runtimeAgentTextStreamDelta(publicChatStructuredEnvelopeAPML("recovered", "still here"))}},
			{EventType: runtimev1.StreamEventType_STREAM_EVENT_COMPLETED, TraceId: "recovery", Payload: &runtimev1.StreamScenarioEvent_Completed{Completed: &runtimev1.ScenarioStreamCompleted{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}}},
		} {
			if err := emit(event); err != nil {
				return err
			}
		}
		return nil
	}})
	writer := localAppConversationDecision(account.LocalAppOperationSendConversationTurn, 0x51, "user-1")
	send := authorizedAgentFixtureClient(t, s, account.ContextWithAuthorizedLocalAppDecision(t.Context(), writer))
	sent, err := send.SendLocalAppConversationTurn(t.Context(), &runtimev1.SendLocalAppConversationTurnRequest{
		AgentHandle: mintLocalAppAgentHandle(writer, alpha), ConversationAnchorId: anchor, RequestId: "recovery",
		Parts: []*runtimev1.LocalAppConversationInputPart{{Part: &runtimev1.LocalAppConversationInputPart_Text{
			Text: &runtimev1.LocalAppConversationTextPart{Text: "hello"},
		}}},
	})
	if err != nil || sent.GetTurnId() == "" {
		t.Fatalf("chat failed during work damage: %v", err)
	}
	capture.waitForMessageType(t, publicChatTurnMessageCommittedType)
	capture.waitForMessageType(t, publicChatTurnCompletedType)
	background := testPresentationBackground(t)
	settings := recoveryCommit(t, s, alpha, 1, &runtimev1.AgentPresentationProfilePatch{AvatarAutoplay: proto.Bool(true)}, background)
	if settings.GetBackgroundAssetRef() == "" {
		t.Fatal("background import returned no reference")
	}
	var raw []byte
	if err = s.backend.DB().QueryRow("SELECT agent_json FROM runtime_local_agent WHERE local_agent_ref=?", alpha).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var stored struct {
		Current struct {
			Ref json.RawMessage `json:"avatarAssetRef"`
		} `json:"presentationProfile"`
		Previous json.RawMessage `json:"previousPresentationProfile"`
	}
	if err = json.Unmarshal(raw, &stored); err != nil || string(stored.Current.Ref) != `{"damaged":true}` || string(stored.Previous) != `["bad"]` {
		t.Fatal("ordinary persistence destroyed original profile", err)
	}
	closeSecond()
	repaired, closeThird := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	if !repaired.isDisplayWorkDamaged(alpha) {
		t.Fatal("unrelated setting cleared damage")
	}
	reader := localAppConversationDecision(account.LocalAppOperationConversationSnapshot, 0x52, "user-1")
	chat := authorizedAgentFixtureClient(t, repaired, account.ContextWithAuthorizedLocalAppDecision(t.Context(), reader))
	view, err := chat.GetLocalAppConversationSnapshot(t.Context(), &runtimev1.GetLocalAppConversationSnapshotRequest{
		AgentHandle: mintLocalAppAgentHandle(reader, alpha), ConversationAnchorId: anchor,
	})
	messages := view.GetSnapshot().GetMessages()
	if err != nil || len(messages) != 2 || messages[1].GetTurnId() != sent.TurnId ||
		localAppConversationTestMessageText(messages[0]) != "hello" || localAppConversationTestMessageText(messages[1]) != "still here" {
		t.Fatalf("normal chat did not survive restart: %v", err)
	}
	dec, ctx := localAppConfigureContext(account.LocalAppOperationPresentationSnapshot, 0x51, "user-1")
	saved, err := readStreamFixture(t, repaired, ctx, &runtimev1.GetAgentPresentationAssetRequest{
		AgentHandle: mintLocalAppAgentHandle(dec, alpha), AssetRef: settings.GetBackgroundAssetRef(),
	})
	if err != nil || !bytes.Equal(saved.content, background.Content) {
		t.Fatalf("saved background unavailable before repair: %v", err)
	}
	updated := recoveryCommit(t, repaired, alpha, 2, &runtimev1.AgentPresentationProfilePatch{ContentFormat: selectBody.ContentFormat}, body)
	if updated.GetBackgroundAssetRef() != settings.GetBackgroundAssetRef() {
		t.Fatal("background saved during work damage was lost on restart and repair")
	}
	if updated.DefaultVoiceReference != "preset_voice_id:chosen" || !updated.AvatarAutoplay || repaired.isDisplayWorkDamaged(alpha) {
		t.Fatal("repair discarded independent settings")
	}
	closeThird()
	restored := newRuntimeAgentServiceForPublicChatStatePath(t, path)
	dec, ctx = localAppConfigureContext(account.LocalAppOperationPresentationSnapshot, 0x62, "user-1")
	current, err := authorizedAgentFixtureClient(t, restored, ctx).GetLocalAppAgentPresentationSnapshot(t.Context(),
		&runtimev1.GetLocalAppAgentPresentationSnapshotRequest{AgentHandle: mintLocalAppAgentHandle(dec, alpha)})
	if err != nil || !proto.Equal(current.GetProjection().GetProfile(), updated) {
		t.Fatalf("repair did not survive restart: %v", err)
	}
	reopened := newDisplayFixture(t, restored, anchor)
	if delivery := reopened.show(t, "first"); delivery.Format != "vrm" || delivery.Revision != updated.WorkRevision {
		t.Fatalf("explicit repair did not restore the selected work: %v", delivery)
	}
	other := showBeta(restored, reopened)
	readBody(restored, reopened.receiver, reopened.id, body.Content)
	readBody(restored, other.receiver, other.id, layered.Content)
	readBody(restored, other.receiver, healthy.id, nil)
	readBody(restored, reopened.receiver, other.id, nil)
	readBody(restored, other.receiver, reopened.id, nil)
	receiver, _ := account.AuthorizedLocalAppDecisionFromContext(other.receiver)
	receiver.SessionID[0]++
	readBody(restored, account.ContextWithAuthorizedLocalAppDecision(t.Context(), receiver), other.id, nil)
}

func TestPresentationRecoveryRefusesAmbiguousIdentityAndReservedMetadata(t *testing.T) {
	for _, raw := range []string{
		`{"localAgentRef":"a","localAgentRef":"b","presentationProfile":3}`,
		`{"ownerUserId":{},"presentationProfile":3}`,
		`{"metadata":{"presentationProfile":{}},"presentationProfile":3}`,
		`{"presentationProfile":3,"unexpectedCoreField":7}`,
		`{"presentationProfile":`,
	} {
		if _, err := decodeStoredAgent([]byte(raw)); err == nil {
			t.Fatalf("corrupt core accepted: %s", raw)
		}
	}
}

func TestWorkRevisionFencesAndIndependentSettings(t *testing.T) {
	p := &runtimev1.AgentPresentationProfile{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM, AvatarAssetRef: "vrm_body", MotionAssetRef: "vrma_listening", Revision: 3, WorkRevision: 2}
	agent := &runtimev1.LocalAgentRecord{PresentationProfile: p, PresentationProfileRevision: 3}
	if err := validatePersistedAgentPresentationProfile(agent); err != nil {
		t.Fatal(err)
	}
	for _, rev := range []uint64{0, 4} {
		p.WorkRevision = rev
		if err := validatePersistedAgentPresentationProfile(agent); err == nil {
			t.Fatalf("accepted invalid work revision %d", rev)
		}
	}
	p.WorkRevision = 2
	previous := selectedWork(p)
	previous.Revision = 1
	previous.WorkRevision = 1
	previous.MotionAssetRef = "vrma_first"
	agent.PreviousPresentationProfile = previous
	if err := validatePersistedAgentPresentationProfile(agent); err != nil {
		t.Fatal(err)
	}
	previous.DefaultVoiceReference = "preset_voice_id:other"
	if err := validatePersistedAgentPresentationProfile(agent); err == nil {
		t.Fatal("voice entered work recovery")
	}
}

func TestPresentationRecoveryAllowsIndependentSettingsOnNonObjectDamageAndBoundsDamagedArchives(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	first, closeFirst := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	alpha := testRuntimeAgentLocalRef("agent-alpha")
	body := testPresentationVRMMaterial()
	selectBody := &runtimev1.AgentPresentationProfilePatch{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum()}
	committed := recoveryCommit(t, first, alpha, 0, selectBody, body)
	// Corrupt presentationProfile to a non-object JSON array and previousPresentationProfile as well.
	recoveryExec(t, first, `UPDATE runtime_local_agent SET agent_json=json_set(agent_json,'$.presentationProfile',json('["not-an-object"]'),'$.previousPresentationProfile',json('["bad-prev"]')) WHERE local_agent_ref=?`, alpha)
	closeFirst()

	second, closeSecond := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	if !second.isDisplayWorkDamaged(alpha) {
		t.Fatal("non-object damaged profile was not marked damaged")
	}
	// Independent settings update (autoplay + voice) must succeed even when damaged profile was non-object JSON.
	updated := recoveryCommit(t, second, alpha, committed.Revision, &runtimev1.AgentPresentationProfilePatch{
		DefaultVoiceReference: proto.String("preset_voice_id:chosen"),
		AvatarAutoplay:        proto.Bool(true),
	})
	if updated.GetDefaultVoiceReference() != "preset_voice_id:chosen" || !updated.GetAvatarAutoplay() {
		t.Fatalf("independent settings update failed: %+v", updated)
	}
	if !second.isDisplayWorkDamaged(alpha) {
		t.Fatal("independent settings update unexpectedly cleared damageCurrent")
	}
	closeSecond()

	// After restart, independent settings survive while work stays quarantined, and explicit repair clears previousRaw too.
	third, closeThird := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	defer closeThird()
	if !third.isDisplayWorkDamaged(alpha) {
		t.Fatal("damageCurrent lost after restart")
	}
	entry, err := third.agentByID(alpha)
	if err != nil || entry.Agent.GetPresentationProfile().GetDefaultVoiceReference() != "preset_voice_id:chosen" || !entry.Agent.GetPresentationProfile().GetAvatarAutoplay() {
		t.Fatalf("independent settings did not survive restart: %+v err=%v", entry, err)
	}
	// Seed two historical #damaged/ archives, then repair damaged body bytes -> archives must stay bounded to 1.
	recoveryExec(t, third, `UPDATE runtime_agent_presentation_material SET content=x'0123' WHERE local_agent_ref=? AND asset_ref=?`, alpha, committed.AvatarAssetRef)
	recoveryExec(t, third, `INSERT INTO runtime_agent_presentation_material(asset_ref, local_agent_ref, asset_role, content_format, file_name, media_type, sha256, byte_length, content, created_at) VALUES ('#damaged/older/ref1', ?, 1, 2, 'old.vrm', 'model/gltf-binary', '00', 2, x'0102', '2025-01-01T00:00:00Z')`, alpha)
	repaired := recoveryCommit(t, third, alpha, updated.Revision, selectBody, body)
	if third.isDisplayWorkDamaged(alpha) || repaired.GetAvatarAssetRef() == "" {
		t.Fatalf("repair failed: %+v", repaired)
	}
	afterEntry, err := third.agentByID(alpha)
	if err != nil || afterEntry.presentation.previousRaw != "" || afterEntry.presentation.currentRaw != "" {
		t.Fatalf("repair left stale raw recovery fields blocking GC: %+v", afterEntry.presentation)
	}
	var damagedCount int
	if err := third.backend.DB().QueryRow(`SELECT COUNT(*) FROM runtime_agent_presentation_material WHERE local_agent_ref=? AND asset_ref LIKE '#damaged/%'`, alpha).Scan(&damagedCount); err != nil {
		t.Fatal(err)
	}
	if damagedCount != maxDamagedPresentationArchivesPerAgent {
		t.Fatalf("damagedCount=%d, want bounded %d", damagedCount, maxDamagedPresentationArchivesPerAgent)
	}
}

func TestPresentationRecoveryReclaimsUnreferencedOwnedCorruptRowsAcrossDifferentRefs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	svc, closeSvc := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	alpha := testRuntimeAgentLocalRef("agent-alpha")
	selectBody := &runtimev1.AgentPresentationProfilePatch{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum()}

	// Seed an unknown-owner row that must never be touched (r166).
	recoveryExec(t, svc, `INSERT INTO runtime_agent_presentation_material(asset_ref, local_agent_ref, asset_role, content_format, file_name, media_type, sha256, byte_length, content, created_at) VALUES ('vrm_foreign', 'unknown-owner', 1, 2, 'foreign.vrm', 'model/gltf-binary', '00', 2, x'0102', '2025-01-01T00:00:00Z')`)

	// Repeat 3 cycles (matching Codex counterexample): commit work_i -> corrupt its bytes -> restart ->
	// commit distinct work_{i+1} with a different asset_ref.
	bin0 := make([]byte, 36)
	bin0[0] = 1
	current := recoveryCommit(t, svc, alpha, 0, selectBody, presentationGLBFixture(fmt.Sprintf(presentationVRMManifest, 36), bin0, bodyRole, "avatar.vrm"))
	for i := range 3 {
		recoveryExec(t, svc, `UPDATE runtime_agent_presentation_material SET content=x'0123' WHERE local_agent_ref=? AND asset_ref=?`, alpha, current.AvatarAssetRef)
		closeSvc()
		svc, closeSvc = newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
		if !svc.isDisplayWorkDamaged(alpha) {
			t.Fatalf("cycle %d: damaged body was not detected on restart", i)
		}
		binNext := make([]byte, 36)
		binNext[0] = byte(i + 2)
		next := recoveryCommit(t, svc, alpha, current.Revision, selectBody, presentationGLBFixture(fmt.Sprintf(presentationVRMManifest, 36), binNext, bodyRole, "avatar.vrm"))
		if next.AvatarAssetRef == current.AvatarAssetRef {
			t.Fatalf("cycle %d reused same asset ref %q", i, next.AvatarAssetRef)
		}
		current = next
	}
	defer closeSvc()

	// Only the active body row may remain in normal refs for alpha (corrupt unreferenced rows must be reclaimed, never accumulating 1->2->3).
	var ownedRows int
	if err := svc.backend.DB().QueryRow(`SELECT COUNT(*) FROM runtime_agent_presentation_material WHERE local_agent_ref=? AND asset_ref NOT LIKE '#damaged/%'`, alpha).Scan(&ownedRows); err != nil {
		t.Fatal(err)
	}
	if ownedRows != 1 {
		t.Fatalf("unreferenced corrupt owned rows leaked: got %d rows, want 1 active row", ownedRows)
	}
	var damagedRows int
	if err := svc.backend.DB().QueryRow(`SELECT COUNT(*) FROM runtime_agent_presentation_material WHERE local_agent_ref=? AND asset_ref LIKE '#damaged/%'`, alpha).Scan(&damagedRows); err != nil {
		t.Fatal(err)
	}
	if damagedRows > maxDamagedPresentationArchivesPerAgent {
		t.Fatalf("damaged archive rows = %d, want <= %d", damagedRows, maxDamagedPresentationArchivesPerAgent)
	}
	// unknown-owner row must stay untouched per r166.
	var foreignRows int
	if err := svc.backend.DB().QueryRow(`SELECT COUNT(*) FROM runtime_agent_presentation_material WHERE local_agent_ref='unknown-owner'`).Scan(&foreignRows); err != nil {
		t.Fatal(err)
	}
	if foreignRows != 1 {
		t.Fatalf("unknown-owner row was unexpectedly touched: got %d, want 1", foreignRows)
	}
}

// buildValidGrayscaleWithTRNSPNG produces a spec-compliant PNG (valid CRCs and IDAT)
// with colorType=0 (grayscale) + tRNS chunk so image/png decodes it to 4 B/px NRGBA.
func buildValidGrayscaleWithTRNSPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, width, height))
	// Paint at least one opaque pixel (non-0x00 gray) so hasPaint accepts the texture.
	img.SetGray(0, 0, color.Gray{Y: 255})
	var base bytes.Buffer
	if err := png.Encode(&base, img); err != nil {
		t.Fatalf("encode base grayscale png: %v", err)
	}
	raw := base.Bytes()
	// Insert a valid tRNS chunk (2-byte gray value = 0x0000) immediately before IDAT.
	idatIdx := bytes.Index(raw, []byte("IDAT"))
	if idatIdx < 4 {
		t.Fatal("encoded PNG missing IDAT chunk")
	}
	insertAt := idatIdx - 4
	trnsPayload := []byte{0x00, 0x00}
	var trns bytes.Buffer
	_ = binary.Write(&trns, binary.BigEndian, uint32(len(trnsPayload)))
	trns.WriteString("tRNS")
	trns.Write(trnsPayload)
	crc := crc32.ChecksumIEEE(append([]byte("tRNS"), trnsPayload...))
	_ = binary.Write(&trns, binary.BigEndian, crc)

	var out bytes.Buffer
	out.Write(raw[:insertAt])
	out.Write(trns.Bytes())
	out.Write(raw[insertAt:])
	return out.Bytes()
}

func TestGLBValidTexturesEnforcesDecodedByteBudget(t *testing.T) {
	// 1. Valid 4x4 grayscale+tRNS PNG must budget 4 B/px (64 B), not 1 B/px (16 B), matching real png.Decode NRGBA size.
	smallGrayTRNS := buildValidGrayscaleWithTRNSPNG(t, 4, 4)
	decoded, err := png.Decode(bytes.NewReader(smallGrayTRNS))
	if err != nil {
		t.Fatalf("decode 4x4 grayscale+tRNS PNG: %v", err)
	}
	nrgba, ok := decoded.(*image.NRGBA)
	if !ok || len(nrgba.Pix) != 64 {
		t.Fatalf("expected 64-byte NRGBA from 4x4 grayscale+tRNS PNG, got %T len=%d", decoded, len(nrgba.Pix))
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(smallGrayTRNS))
	if err != nil || format != "png" {
		t.Fatalf("DecodeConfig failed: format=%q err=%v", format, err)
	}
	budget := int64(cfg.Width) * int64(cfg.Height) * int64(decodedBytesPerPixel(format, cfg.ColorModel))
	if budget != int64(len(nrgba.Pix)) {
		t.Fatalf("4x4 grayscale+tRNS decoded budget = %d, actual decoded bytes = %d", budget, len(nrgba.Pix))
	}

	checkGLB := func(pngBytes []byte) bool {
		var work glbWork
		rawJSON := fmt.Sprintf(`{"bufferViews":[{"byteOffset":0,"byteLength":%d}],"images":[{"bufferView":0,"mimeType":"image/png"}]}`, len(pngBytes))
		if err := json.Unmarshal([]byte(rawJSON), &work); err != nil {
			t.Fatal(err)
		}
		return work.validTextures(pngBytes)
	}
	if !checkGLB(smallGrayTRNS) {
		t.Fatal("valid 4x4 grayscale+tRNS PNG was unexpectedly rejected")
	}

	// 2. Valid 4096x4097 grayscale+tRNS PNG decodes to >64 MiB NRGBA (67,125,248 B) even though 1 B/px would be 16 MiB.
	overBudgetGrayTRNS := buildValidGrayscaleWithTRNSPNG(t, 4096, 4097)
	if checkGLB(overBudgetGrayTRNS) {
		t.Fatal("4096x4097 grayscale+tRNS PNG (>64 MiB decoded) bypassed 64 MiB texture byte budget")
	}

	// 3. Valid 16-bit grayscale model must budget 8 B/px (NRGBA64).
	if got := decodedBytesPerPixel("png", color.Gray16Model); got != 8 {
		t.Fatalf("png Gray16Model decodedBytesPerPixel = %d, want 8", got)
	}
}

func TestPresentationRecoveryExplicitEmptyAvatarRefClearsDamagedWorkAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.db")
	first, closeFirst := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	alpha := testRuntimeAgentLocalRef("agent-alpha")
	recoveryExec(t, first, `UPDATE runtime_local_agent SET agent_json=json_set(agent_json,'$.presentationProfile.avatarAssetRef',json('{"damaged":true}')) WHERE local_agent_ref=?`, alpha)
	closeFirst()

	second, closeSecond := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	if !second.isDisplayWorkDamaged(alpha) {
		t.Fatal("expected damaged work after reload")
	}
	anchor := openPublicChatTestAnchor(t, second, "agent-alpha", "desktop.app", "user-1")
	display := newDisplayFixture(t, second, anchor)
	if decision := display.send(t, "prepare", "first", "", nil); decision.State != "invalid-work" {
		t.Fatalf("before explicit clear prepare state = %q, want invalid-work", decision.State)
	}

	// Explicitly clearing avatarAssetRef: "" via patch must clear quarantined damaged work.
	recoveryCommit(t, second, alpha, 0, &runtimev1.AgentPresentationProfilePatch{
		AvatarAssetRef: proto.String(""),
	})
	if second.isDisplayWorkDamaged(alpha) {
		t.Fatal("explicit empty avatarAssetRef patch did not clear damaged work in memory")
	}
	closeSecond()

	third, closeThird := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	defer closeThird()
	if third.isDisplayWorkDamaged(alpha) {
		t.Fatal("damaged work resurrected after restart following explicit empty avatarAssetRef clear")
	}
	displayAfter := newDisplayFixture(t, third, openPublicChatTestAnchor(t, third, "agent-alpha", "desktop.app", "user-1"))
	if decision := displayAfter.send(t, "prepare", "first", "", nil); decision.State == "invalid-work" {
		t.Fatalf("after restart prepare still returned invalid-work: %+v", decision)
	}
}
