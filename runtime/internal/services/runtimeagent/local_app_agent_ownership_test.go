package runtimeagent

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func localAppAgentOwnershipMediaOnlySnapshot(t *testing.T) localAgentSourceSnapshotV2 {
	t.Helper()
	verified := verifiedRealmSourceMaterializationVectorV3(t, "world-character")
	snapshot, err := finalizeLocalAgentSourceSnapshotV2(
		verified,
		realmSourceMaterializationProductTestLocalAgentRef("media-only-avatar-projection"),
	)
	if err != nil {
		t.Fatal(err)
	}
	profileValue := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	presentation := profileValue["presentation"].(map[string]any)
	delete(presentation, "avatarResourceRef")
	profileValue["assets"].(map[string]any)["externalRefs"] = []any{}
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(profileValue)
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func localAppAgentOwnershipAvatarService(snapshot localAgentSourceSnapshotV2) *Service {
	return localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
	}, snapshot)
}

func localAppAgentOwnershipAvatarServiceWithSnapshotResolver(
	resolve func(context.Context, string) (localAgentSourceSnapshotV2, bool, error),
	snapshot localAgentSourceSnapshotV2,
) *Service {
	return &Service{
		agents: map[string]*agentEntry{
			snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
				LocalAgentRef:       snapshot.LocalAgentRef,
				DisplayName:         "宋濂",
				OwnerUserId:         "acct-1",
				LifecycleStatus:     runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
				SourceContextStatus: localAgentSourceContextStatusV2(snapshot),
			}},
		},
		publicChatSourceSnapshotResolve: resolve,
	}
}

func TestLocalAppAgentOwnershipRequiresCurrentOwnerAndActiveLifecycle(t *testing.T) {
	svc := &Service{agents: map[string]*agentEntry{
		"agent-active-zeta": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-active-zeta", DisplayName: "Zeta Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-active-alpha-b": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-active-alpha-b", DisplayName: "Alpha Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-active-alpha-a": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-active-alpha-a", DisplayName: "Alpha Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-other-owner": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-other-owner", DisplayName: "Other Owner", OwnerUserId: "acct-2",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-suspended": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-suspended", DisplayName: "Suspended Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED,
		}},
	}}
	owned, err := svc.OwnsActiveLocalAgent(context.Background(), "acct-1", "agent-active-zeta")
	if err != nil || !owned {
		t.Fatalf("active ownership = (%v, %v)", owned, err)
	}
	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]string{
		{"agent-active-alpha-a", "Alpha Agent"},
		{"agent-active-alpha-b", "Alpha Agent"},
		{"agent-active-zeta", "Zeta Agent"},
	}
	if len(inventory) != len(want) {
		t.Fatalf("active owned inventory = %+v", inventory)
	}
	for index, expected := range want {
		if inventory[index].LocalAgentID != expected[0] || inventory[index].DisplayName != expected[1] {
			t.Fatalf("active owned inventory[%d] = %+v, want id=%q name=%q", index, inventory[index], expected[0], expected[1])
		}
	}
	for _, input := range [][2]string{{"acct-2", "agent-active-zeta"}, {"acct-1", "agent-suspended"}, {"acct-1", "agent-missing"}} {
		owned, err := svc.OwnsActiveLocalAgent(context.Background(), input[0], input[1])
		if err != nil || owned {
			t.Fatalf("ownership(%q, %q) = (%v, %v)", input[0], input[1], owned, err)
		}
	}
}

func TestLocalAppAgentAccountProjectionRejectsNonCanonicalIdentity(t *testing.T) {
	svc := &Service{agents: map[string]*agentEntry{
		"agent-invalid": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: " agent-invalid", DisplayName: "Invalid Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
	}}
	if _, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1"); err == nil {
		t.Fatal("non-canonical Agent identity entered the account projection")
	}
}
