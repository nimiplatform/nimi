package runtimeagent

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestCapturedPartnerRetainsOwnedDisplayWithoutCurrentCharacter(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	snapshot.Semantic.Source.Origin.Kind = "manual"
	fields := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	fields["presentation"].(map[string]any)["avatarResourceRef"] = "original-avatar"
	fields["identity"].(map[string]any)["summary"] = "Original profile"
	var err error
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(fields)
	if err != nil {
		t.Fatal(err)
	}
	s := localAppAgentOwnershipAvatarService(snapshot)
	req := &runtimev1.GetAgentRequest{AgentId: snapshot.LocalAgentRef}
	read := func(owner string) (*runtimev1.GetAgentResponse, error) {
		return s.GetAgent(desktopAccountProductTestPrincipalContext(owner, make(chan struct{})), req)
	}
	if _, err := read("someone-else"); err == nil {
		t.Fatal("foreign owner read the profile")
	}
	res, err := read("acct-1")
	if err != nil {
		t.Fatal(err)
	}
	p := res.GetCapturedProfile()
	if p.GetSummary() != "Original profile" || p.GetAvatarResourceId() != "original-avatar" || p.GetWorldName() == "" {
		t.Fatal("missing captured profile")
	}
	res.Agent.SourceContextStatus.SnapshotHash = "mismatched"
	if profile, err := s.capturedPartnerProfile(t.Context(), res.Agent); err == nil || profile != nil {
		t.Fatal("exposed a mismatched snapshot")
	}
}

func TestCapturedPartnerRelationshipsKeepOtherEndpointsEvenWithTheSameName(t *testing.T) {
	name := "Echo"
	summary := "An old acquaintance"
	world := realmSourceCompilerWorldCoreV3{
		Entities: []realmSourceCompilerWorldEntityRefV3{
			{EntityID: "before", Kind: "character", Label: &name},
			{EntityID: "after", Kind: "character", Label: &name},
		},
		Relationships: []realmSourceCompilerWorldRelationshipV3{
			{RelationshipID: "in", SourceEntityID: "before", TargetEntityID: "self", Type: "friend", Summary: &summary},
			{RelationshipID: "out", SourceEntityID: "self", TargetEntityID: "after", Type: "friend", Summary: &summary},
			{RelationshipID: "other", SourceEntityID: "before", TargetEntityID: "after", Type: "friend", Summary: &summary},
		},
	}
	rows := capturedPartnerRelationships("self", world, nil)
	if len(rows) != 2 || rows[0].TargetEntityId != "before" || rows[1].TargetEntityId != "after" || rows[0].Name != name || rows[1].TargetKind != "character" {
		t.Fatalf("wrong captured endpoints: %v", rows)
	}
}
