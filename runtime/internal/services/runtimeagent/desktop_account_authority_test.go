package runtimeagent

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

type testAccountProjectionProvider struct {
	accountID string
	available bool
}

func (p testAccountProjectionProvider) AuthenticatedRuntimeProjection(context.Context) (*runtimev1.AccountProjection, bool) {
	if !p.available && p.accountID == "" {
		return nil, false
	}
	return &runtimev1.AccountProjection{AccountId: p.accountID}, true
}

func desktopAccountProductTestPrincipalContext(accountID string, invalidated <-chan struct{}) context.Context {
	principal := protectedprincipal.NewDesktopAccountProduct(
		&runtimev1.AccountProjection{AccountId: accountID, RealmEnvironmentId: "realm-test"},
		7, [32]byte{2}, invalidated,
	)
	return protectedprincipal.With(context.Background(), principal)
}

func TestDesktopAccountProductIdentityRejectsWrongOwnerAndInvalidation(t *testing.T) {
	t.Parallel()
	svc := &Service{}
	invalidated := make(chan struct{})
	callContext := desktopAccountProductTestPrincipalContext("account-current", invalidated)
	requestContext := &runtimev1.AgentRequestContext{
		AppId: "nimi.desktop", SubjectUserId: "account-current", OwnerUserId: "account-current",
		RuntimeSourceRef: "runtime-source", LocalAgentRef: "local-agent:runtime-current",
	}
	identity, err := localAgentIdentityFromContext(requestContext)
	if err != nil {
		t.Fatalf("identity: %v", err)
	}
	if err := svc.authorizeDesktopAgentIdentity(callContext, requestContext, identity, "runtime.agent.write"); err != nil {
		t.Fatalf("current-account identity should be authorized: %v", err)
	}
	requestContext.OwnerUserId = "account-other"
	requestContext.SubjectUserId = "account-other"
	identity, err = localAgentIdentityFromContext(requestContext)
	if err != nil {
		t.Fatalf("wrong-owner identity shape: %v", err)
	}
	if err := svc.authorizeDesktopAgentIdentity(callContext, requestContext, identity, "runtime.agent.write"); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("wrong owner must fail before domain mutation, got %v", err)
	}
	close(invalidated)
	if err := svc.revalidateProtectedAccountIdentity(callContext, identity); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("account generation invalidation must remain protected and fail closed, got %v", err)
	}
}

func TestDesktopTerminateAgentRequiresOwnedSelector(t *testing.T) {
	t.Parallel()
	svc := newRuntimeAgentTestService(t)
	target := testMaterializeLocalAgent(t, svc, "account-current", "remove-this-partner")
	other := testMaterializeLocalAgent(t, svc, "account-other", "keep-this-partner")
	invalidated := make(chan struct{})
	close(invalidated)
	ctx := desktopAccountProductTestPrincipalContext("account-current", make(chan struct{}))
	selector := func() *runtimev1.AgentRequestContext { return &runtimev1.AgentRequestContext{AppId: "nimi.desktop"} }
	for _, tc := range []struct {
		name     string
		ctx      context.Context
		selector *runtimev1.AgentRequestContext
		id       string
		code     codes.Code
	}{
		{"wrong owner", ctx, selector(), other, codes.NotFound},
		{"foreign app", ctx, &runtimev1.AgentRequestContext{AppId: "another.app"}, target, codes.PermissionDenied},
		{"body identity", ctx, &runtimev1.AgentRequestContext{AppId: "nimi.desktop", LocalAgentRef: other}, target, codes.InvalidArgument},
		{"missing selector", ctx, nil, target, codes.InvalidArgument},
		{"missing id", ctx, selector(), "", codes.InvalidArgument},
		{"retired session", desktopAccountProductTestPrincipalContext("account-current", invalidated), selector(), target, codes.Unauthenticated},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := svc.TerminateAgent(tc.ctx, &runtimev1.TerminateAgentRequest{Context: tc.selector, AgentId: tc.id})
			if status.Code(err) != tc.code {
				t.Fatalf("expected %v, got %v", tc.code, err)
			}
		})
	}
	if _, err := svc.agentByID(target); err != nil {
		t.Fatalf("denied call changed target: %v", err)
	}
	response, err := svc.TerminateAgent(ctx, &runtimev1.TerminateAgentRequest{Context: selector(), AgentId: target})
	if err != nil || !response.GetAck().GetOk() {
		t.Fatalf("remove own partner: %v, %v", response, err)
	}
	if _, err := svc.agentByID(target); status.Code(err) != codes.NotFound {
		t.Fatalf("removed partner still present: %v", err)
	}
	if _, err := svc.agentByID(other); err != nil {
		t.Fatalf("other account's partner changed: %v", err)
	}
}

func TestM1DesktopAccountRuntimeAgentOwnershipMatrix(t *testing.T) {
	svc := newRuntimeAgentTestService(t)
	currentAgentID := testMaterializeLocalAgent(t, svc, "account-current", "m1-current-agent")
	otherAgentID := testMaterializeLocalAgent(t, svc, "account-other", "m1-other-agent")
	callContext := desktopAccountProductTestPrincipalContext("account-current", make(chan struct{}))
	selector := func() *runtimev1.AgentRequestContext { return &runtimev1.AgentRequestContext{AppId: "nimi.desktop"} }
	assertWrongOwner := func(t *testing.T, err error) {
		t.Helper()
		if status.Code(err) != codes.NotFound {
			t.Fatalf("wrong-owner call did not fail closed before domain work: %v", err)
		}
	}

	t.Run("GetAgentState", func(t *testing.T) {
		_, err := svc.GetAgentState(callContext, &runtimev1.GetAgentStateRequest{Context: selector(), AgentId: otherAgentID})
		assertWrongOwner(t, err)
		response, err := svc.GetAgentState(callContext, &runtimev1.GetAgentStateRequest{Context: selector(), AgentId: currentAgentID})
		if err != nil || response.GetState() == nil {
			t.Fatalf("current owner state=%+v err=%v", response, err)
		}
	})
	t.Run("UpdateAgentState", func(t *testing.T) {
		mutation := []*runtimev1.AgentStateMutation{{Mutation: &runtimev1.AgentStateMutation_SetDyadicContext{SetDyadicContext: &runtimev1.AgentStateSetDyadicContext{UserId: "account-current"}}}}
		_, err := svc.UpdateAgentState(callContext, &runtimev1.UpdateAgentStateRequest{Context: selector(), AgentId: otherAgentID, Mutations: mutation})
		assertWrongOwner(t, err)
		if _, err := svc.UpdateAgentState(callContext, &runtimev1.UpdateAgentStateRequest{Context: selector(), AgentId: currentAgentID, Mutations: mutation}); err != nil {
			t.Fatalf("current owner update state: %v", err)
		}
	})
	t.Run("EnableAutonomy", func(t *testing.T) {
		_, err := svc.EnableAutonomy(callContext, &runtimev1.EnableAutonomyRequest{Context: selector(), AgentId: otherAgentID})
		assertWrongOwner(t, err)
		before, err := svc.GetAgent(callContext, &runtimev1.GetAgentRequest{Context: selector(), AgentId: currentAgentID})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.SetAutonomyConfig(callContext, &runtimev1.SetAutonomyConfigRequest{Context: selector(), AgentId: currentAgentID, ExpectedAutonomyRevision: proto.Uint64(before.GetAgent().GetAutonomy().GetRevision()), Config: &runtimev1.AgentAutonomyConfig{Mode: runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_LOW, DailyTokenBudget: 100, MaxBackgroundOutputTokens: 10}}); err != nil {
			t.Fatalf("prepare current owner autonomy: %v", err)
		}
		response, err := svc.EnableAutonomy(callContext, &runtimev1.EnableAutonomyRequest{Context: selector(), AgentId: currentAgentID})
		if err != nil || !response.GetAutonomy().GetEnabled() {
			t.Fatalf("current owner enable=%+v err=%v", response, err)
		}
	})
	t.Run("DisableAutonomy", func(t *testing.T) {
		_, err := svc.DisableAutonomy(callContext, &runtimev1.DisableAutonomyRequest{Context: selector(), AgentId: otherAgentID})
		assertWrongOwner(t, err)
		response, err := svc.DisableAutonomy(callContext, &runtimev1.DisableAutonomyRequest{Context: selector(), AgentId: currentAgentID})
		if err != nil || response.GetAutonomy().GetEnabled() {
			t.Fatalf("current owner disable=%+v err=%v", response, err)
		}
	})
	t.Run("SetAutonomyConfig", func(t *testing.T) {
		config := &runtimev1.AgentAutonomyConfig{Mode: runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_LOW, DailyTokenBudget: 100, MaxBackgroundOutputTokens: 10}
		_, err := svc.SetAutonomyConfig(callContext, &runtimev1.SetAutonomyConfigRequest{Context: selector(), AgentId: otherAgentID, ExpectedAutonomyRevision: proto.Uint64(1), Config: config})
		assertWrongOwner(t, err)
		before, err := svc.GetAgent(callContext, &runtimev1.GetAgentRequest{Context: selector(), AgentId: currentAgentID})
		if err != nil {
			t.Fatal(err)
		}
		response, err := svc.SetAutonomyConfig(callContext, &runtimev1.SetAutonomyConfigRequest{Context: selector(), AgentId: currentAgentID, ExpectedAutonomyRevision: proto.Uint64(before.GetAgent().GetAutonomy().GetRevision()), Config: config})
		if err != nil || response.GetAutonomy().GetConfig().GetDailyTokenBudget() != 100 {
			t.Fatalf("current owner config=%+v err=%v", response, err)
		}
	})
	t.Run("SetAutonomyConfigAtomicCAS", func(t *testing.T) {
		before, err := svc.GetAgent(callContext, &runtimev1.GetAgentRequest{Context: selector(), AgentId: currentAgentID})
		if err != nil {
			t.Fatal(err)
		}
		revision := before.GetAgent().GetAutonomy().GetRevision()
		request := &runtimev1.SetAutonomyConfigRequest{
			Context: selector(), AgentId: currentAgentID,
			Config:                   &runtimev1.AgentAutonomyConfig{Mode: runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_MEDIUM, DailyTokenBudget: 500, MaxBackgroundOutputTokens: 50},
			ExpectedAutonomyRevision: proto.Uint64(revision), Enabled: proto.Bool(true),
		}
		response, err := svc.SetAutonomyConfig(callContext, request)
		if err != nil || !response.GetAutonomy().GetEnabled() || response.GetAutonomy().GetRevision() != revision+1 {
			t.Fatalf("first-party autonomy CAS=%+v err=%v", response, err)
		}
		_, err = svc.SetAutonomyConfig(callContext, &runtimev1.SetAutonomyConfigRequest{
			Context: selector(), AgentId: currentAgentID, Config: request.GetConfig(),
			ExpectedAutonomyRevision: proto.Uint64(revision), Enabled: proto.Bool(false),
		})
		if status.Code(err) != codes.Aborted {
			t.Fatalf("stale first-party autonomy CAS code=%s err=%v", status.Code(err), err)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AGENT_AUTONOMY_REVISION_CONFLICT {
			t.Fatalf("stale first-party autonomy reason=%s ok=%v", reason, ok)
		}
	})

}
