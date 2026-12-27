package runtimeagent

import (
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func personalAgentDecision(seed byte, account string) accountservice.LocalAppCallerDecision {
	decision := localAppReferenceDecision(seed, account)
	decision.ActivatedDomains = "agent.local,agent.personal"
	decision.AccountGeneration = 1
	return decision
}

func personalInventory(t *testing.T, svc *Service, decision accountservice.LocalAppCallerDecision) *runtimev1.ListLocalAppAgentReferencesResponse {
	t.Helper()
	svc.localAppIngressRevalidator = discoveryFence{decision: decision}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), decision)
	list, err := svc.ListLocalAppAgentReferences(ctx, &runtimev1.ListLocalAppAgentReferencesRequest{PersonalOnly: proto.Bool(true)})
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func pinPersonalAgent(t *testing.T, svc *Service, decision accountservice.LocalAppCallerDecision, handle string) string {
	t.Helper()
	svc.localAppIngressRevalidator = discoveryFence{decision: decision}
	decision.Operation = accountservice.LocalAppOperationPersonalAgentPin
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), decision)
	result, err := svc.SetPersonalAgentPin(ctx, &runtimev1.SetPersonalAgentPinRequest{AgentHandle: handle})
	if err != nil {
		t.Fatal(err)
	}
	return result.PinnedAgentBinding
}

func TestPersonalAgentPinSurvivesHostRestartAcrossAppsAndClearsOnDeletion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "local-state.json")
	desktop := personalAgentDecision(1, "user-1")
	web := personalAgentDecision(2, "user-1")
	web.AppID, web.RegisteredAppSubject = "nimi.web", "another-registered-subject"
	var selected *runtimev1.LocalAppAgentReference
	func() {
		svc, closeService := openRuntimeAgentTestComposition(t, path)
		defer closeService()
		testMaterializeLocalAgent(t, svc, desktop.AccountID, "partner")
		list := personalInventory(t, svc, desktop)
		if list.PinnedAgentBinding != nil || len(list.References) != 1 {
			t.Fatalf("unexpected first use: %v", list)
		}
		selected = list.References[0]
		if pin := pinPersonalAgent(t, svc, desktop, selected.AgentHandle); pin != selected.AgentBinding {
			t.Fatalf("pin = %q, want %q", pin, selected.AgentBinding)
		}
		ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), desktop)
		ordinary, err := svc.ListLocalAppAgentReferences(ctx, &runtimev1.ListLocalAppAgentReferencesRequest{})
		if err != nil || ordinary.PinnedAgentBinding != nil || len(ordinary.References) != 1 || ordinary.References[0].LifecycleStatus != nil {
			t.Fatalf("ordinary query exposed personal state: %v %v", ordinary, err)
		}
	}()
	svc, closeService := openRuntimeAgentTestComposition(t, path)
	defer closeService()
	list := personalInventory(t, svc, web)
	if len(list.References) != 1 || list.GetPinnedAgentBinding() == "" || list.GetPinnedAgentBinding() != list.References[0].AgentBinding ||
		list.GetPinnedAgentBinding() == selected.AgentBinding || list.References[0].AgentHandle == selected.AgentHandle {
		t.Fatalf("pin did not resolve under the other App: %v", list)
	}
	other := personalInventory(t, svc, personalAgentDecision(3, "other"))
	if other.PinnedAgentBinding != nil || len(other.References) != 0 {
		t.Fatalf("another account received personal state: %v", other)
	}
	if pin := pinPersonalAgent(t, svc, web, ""); pin != "" {
		t.Fatalf("clear returned %q", pin)
	}
	list = personalInventory(t, svc, desktop)
	if list.PinnedAgentBinding == nil || list.GetPinnedAgentBinding() != "" {
		t.Fatalf("clear reverted to first use: %v", list)
	}
	pinPersonalAgent(t, svc, desktop, list.References[0].AgentHandle)
	testMaterializeLocalAgent(t, svc, desktop.AccountID, "survivor")
	if _, err := svc.TerminateAgent(t.Context(), &runtimev1.TerminateAgentRequest{Context: testRuntimeAgentIdentityContext("partner")}); err != nil {
		t.Fatal(err)
	}
	list = personalInventory(t, svc, web)
	if list.PinnedAgentBinding == nil || list.GetPinnedAgentBinding() != "" || len(list.References) != 1 {
		t.Fatalf("deletion lost the user's choice or selected another partner: %v", list)
	}
}

func TestDeletingAnUnpinnedPartnerDoesNotRestoreFirstUseOrChangeAnotherPin(t *testing.T) {
	svc := newRuntimeAgentTestService(t)
	owner := personalAgentDecision(1, "user-1")
	remove := func(name string) {
		t.Helper()
		if _, err := svc.TerminateAgent(t.Context(), &runtimev1.TerminateAgentRequest{Context: testRuntimeAgentIdentityContext(name)}); err != nil {
			t.Fatal(err)
		}
	}
	testMaterializeLocalAgent(t, svc, owner.AccountID, "first")
	remove("first")
	empty := personalInventory(t, svc, owner)
	if empty.PinnedAgentBinding == nil || empty.GetPinnedAgentBinding() != "" || len(empty.References) != 0 {
		t.Fatalf("deletion re-enabled initial selection: %v", empty)
	}
	testMaterializeLocalAgent(t, svc, owner.AccountID, "chosen")
	pin := pinPersonalAgent(t, svc, owner, personalInventory(t, svc, owner).References[0].AgentHandle)
	testMaterializeLocalAgent(t, svc, owner.AccountID, "other")
	remove("other")
	if current := personalInventory(t, svc, owner).GetPinnedAgentBinding(); current != pin {
		t.Fatal("deleting an unrelated partner changed the pin")
	}
}

func TestPersonalAgentInventoryLifecycleAndInvalidTargets(t *testing.T) {
	svc := newRuntimeAgentTestService(t)
	d := personalAgentDecision(1, "user-1")
	active := testMaterializeLocalAgent(t, svc, d.AccountID, "active")
	paused := testMaterializeLocalAgent(t, svc, d.AccountID, "paused")
	starting := testMaterializeLocalAgent(t, svc, d.AccountID, "starting")
	deleting := testMaterializeLocalAgent(t, svc, d.AccountID, "deleting")
	foreign := testMaterializeLocalAgent(t, svc, "user-2", "foreign")
	pin := pinPersonalAgent(t, svc, d, mintLocalAppAgentHandle(d, paused))
	svc.mu.Lock()
	svc.agents[paused].Agent.LifecycleStatus = runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED
	svc.agents[starting].Agent.LifecycleStatus = runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_INITIALIZING
	for _, entry := range svc.agents {
		entry.Agent.DisplayName = "Same name"
	}
	svc.mu.Unlock()
	svc.beginAgentTerminationFence(deleting)
	defer svc.endAgentTerminationFence(deleting)
	list := personalInventory(t, svc, d)
	want := map[string]runtimev1.AgentLifecycleStatus{
		MintLocalAppAgentBinding(d, active):   runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		MintLocalAppAgentBinding(d, paused):   runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED,
		MintLocalAppAgentBinding(d, starting): runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_INITIALIZING,
		MintLocalAppAgentBinding(d, deleting): runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATING,
	}
	if list.GetPinnedAgentBinding() != pin || strings.Contains(list.String(), localAgentRefPrefix) {
		t.Fatalf("inactive pin changed or private identity leaked: %v", list)
	}
	for _, item := range list.References {
		state, found := want[item.AgentBinding]
		if !found || state != item.GetLifecycleStatus() || (item.AgentHandle != "") != (state == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE) {
			t.Fatalf("unexpected lifecycle or handle: %v", item)
		}
		delete(want, item.AgentBinding)
	}
	if len(want) != 0 {
		t.Fatalf("incomplete personal inventory: %v", want)
	}
	pinDecision := d
	pinDecision.Operation = accountservice.LocalAppOperationPersonalAgentPin
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), pinDecision)
	for _, handle := range []string{active, pin, mintLocalAppAgentHandle(d, paused), mintLocalAppAgentHandle(d, deleting), mintLocalAppAgentHandle(d, foreign), mintLocalAppAgentHandle(personalAgentDecision(2, d.AccountID), active)} {
		if _, err := svc.SetPersonalAgentPin(ctx, &runtimev1.SetPersonalAgentPinRequest{AgentHandle: handle}); status.Code(err) != codes.PermissionDenied {
			t.Fatalf("invalid pin %q: %v", handle, err)
		}
	}
	if result := pinPersonalAgent(t, svc, d, mintLocalAppAgentHandle(d, active)); result != MintLocalAppAgentBinding(d, active) {
		t.Fatal("a new target did not replace the suspended pin")
	}
}

func TestPersonalAgentInventoryAndPinRequireBothScopesThroughPublication(t *testing.T) {
	svc := newRuntimeAgentTestService(t)
	d := personalAgentDecision(1, "user-1")
	for _, domains := range []string{"agent.local", "agent.personal"} {
		restricted := d
		restricted.ActivatedDomains = domains
		for _, initial := range []accountservice.LocalAppCallerDecision{restricted, d} {
			svc.localAppIngressRevalidator = discoveryFence{decision: restricted}
			readCtx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), initial)
			if _, err := svc.ListLocalAppAgentReferences(readCtx, &runtimev1.ListLocalAppAgentReferencesRequest{PersonalOnly: proto.Bool(true)}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("inventory with %s: %v", domains, err)
			}
			initial.Operation = localappop.OperationPersonalAgentPin
			writeCtx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), initial)
			if _, err := svc.SetPersonalAgentPin(writeCtx, &runtimev1.SetPersonalAgentPinRequest{}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("clear with %s: %v", domains, err)
			}
		}
	}
	if personalInventory(t, svc, d).PinnedAgentBinding != nil {
		t.Fatal("denied clear changed the first-use state")
	}
}

func TestPersonalAgentInventoryDoesNotReportAnIncompleteProjectionAsEmpty(t *testing.T) {
	svc := newRuntimeAgentTestService(t)
	d := personalAgentDecision(1, "user-1")
	ref := testMaterializeLocalAgent(t, svc, d.AccountID, "paused")
	svc.mu.Lock()
	svc.agents[ref].Agent.LifecycleStatus = runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED
	svc.agents[ref].Agent.DisplayName = ""
	svc.mu.Unlock()
	svc.localAppIngressRevalidator = discoveryFence{decision: d}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), d)
	list, err := svc.ListLocalAppAgentReferences(ctx, &runtimev1.ListLocalAppAgentReferencesRequest{PersonalOnly: proto.Bool(true)})
	if status.Code(err) != codes.Unavailable || list != nil {
		t.Fatalf("incomplete inventory returned %v %v", list, err)
	}
}
