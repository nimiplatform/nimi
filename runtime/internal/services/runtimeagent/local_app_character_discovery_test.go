package runtimeagent

import (
	"context"
	"strings"
	"sync"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

type discoveryFence struct {
	decision   accountservice.LocalAppCallerDecision
	denyCommit bool
}

func (f discoveryFence) AuthorizeLocalAppIngress(ctx context.Context, ingress localappop.Ingress) (context.Context, error) {
	classification, err := localappop.ClassifyIngress(ingress)
	if err != nil {
		return nil, err
	}
	decision := f.decision
	decision.Operation = classification.Operation
	decision.OperationCapability = string(classification.Domain)
	return accountservice.ContextWithAuthorizedLocalAppDecision(ctx, decision), nil
}
func (f discoveryFence) CommitLocalAppIngress(ctx context.Context, ingress localappop.Ingress, commit func(context.Context) error) error {
	if f.denyCommit {
		return status.Error(codes.PermissionDenied, "revoked")
	}
	current, err := f.AuthorizeLocalAppIngress(ctx, ingress)
	if err != nil {
		return err
	}
	return commit(current)
}

func TestCharacterAcquisitionCreatesThenReusesStablePartnerWithoutReplacingSnapshot(t *testing.T) {
	svc, issuer, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	_, source := realmSourceMaterializationServiceTestRequest(t, "world-character", "source")
	decision := localAppReferenceDecision(0x31, source.Context.OwnerUserId)
	decision.AccountGeneration = 1
	fence := discoveryFence{decision: decision}
	svc.localAppIngressRevalidator = fence
	ctx, _ := fence.AuthorizeLocalAppIngress(context.Background(), localappop.IngressCharacterSourceConnect)
	first, err := svc.ConnectLocalAppCharacterSource(ctx, &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: source.SourceRef, RequestId: "first"})
	if err != nil || !first.GetCreated() || first.GetPartner() == nil {
		t.Fatalf("create: %v %v", first, err)
	}
	revised := proto.Clone(source.SourceRef).(*runtimev1.CharacterSourceRefV3)
	revised.GetWorldCharacter().SourceHash = strings.Repeat("b", 64)
	second, err := svc.ConnectLocalAppCharacterSource(ctx, &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: revised, RequestId: "second"})
	if err != nil || second.GetCreated() || !proto.Equal(first.Partner, second.Partner) {
		t.Fatalf("reuse: %v %v", second, err)
	}
	assertRealmSourceMaterializationIssuerCalls(t, issuer, 1, 1, 0)
	refs, err := svc.ListOwnedActiveLocalAgents(context.Background(), decision.AccountID)
	if err != nil || len(refs) != 1 {
		t.Fatalf("inventory: %v %v", refs, err)
	}
	entry, _ := svc.agentByID(refs[0].LocalAgentID)
	if !proto.Equal(entry.Agent.GetSourceContextStatus().GetSourceRef(), source.SourceRef) {
		t.Fatal("reuse changed original source snapshot")
	}
	other := proto.Clone(source.SourceRef).(*runtimev1.CharacterSourceRefV3)
	other.GetWorldCharacter().WorldId = "another-world"
	if _, err := svc.ConnectLocalAppCharacterSource(ctx, &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: other, RequestId: "inconsistent-world"}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("source with inconsistent world ownership: %v", err)
	}
	other.GetWorldCharacter().WorldEntityRef.WorldId = "another-world"
	partner, err := svc.ConnectLocalAppCharacterSource(ctx, &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: other, RequestId: "different-world"})
	if reason, _ := grpcerr.ExtractReasonCode(err); status.Code(err) != codes.FailedPrecondition || reason != runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE || partner != nil {
		t.Fatalf("different world reused the existing partner or mismatched issuer: %v %v", partner, err)
	}
	svc.beginAgentTerminationFence(refs[0].LocalAgentID)
	defer svc.endAgentTerminationFence(refs[0].LocalAgentID)
	partner, err = svc.ConnectLocalAppCharacterSource(ctx, &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: source.SourceRef, RequestId: "terminating"})
	if reason, _ := grpcerr.ExtractReasonCode(err); status.Code(err) != codes.FailedPrecondition || reason != runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE || partner != nil {
		t.Fatalf("reused terminating partner: %v %v", partner, err)
	}
}

func TestCharacterAcquisitionConcurrentAppsReuseOnePartnerWithFreshHandles(t *testing.T) {
	svc, _, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	_, source := realmSourceMaterializationServiceTestRequest(t, "world-character", "source")
	svc.localAppIngressRevalidator = localAppIngressRevalidatorFunc(func(ctx context.Context, ingress localappop.Ingress) (context.Context, error) {
		decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
		return discoveryFence{decision: decision}.AuthorizeLocalAppIngress(ctx, ingress)
	})
	var wg sync.WaitGroup
	var results [2]*runtimev1.ConnectLocalAppCharacterSourceResponse
	var errs [2]error
	var callers [2]accountservice.LocalAppCallerDecision
	for i, app := range []string{"nimi.desktop", "nimi.web"} {
		d := localAppReferenceDecision(byte(i+1), source.Context.OwnerUserId)
		d.AccountGeneration, d.AppID, d.RegisteredAppSubject = 1, app, "registered-"+app
		callers[i] = d
		ctx, err := (discoveryFence{decision: d}).AuthorizeLocalAppIngress(t.Context(), localappop.IngressCharacterSourceConnect)
		if err != nil {
			t.Fatal(err)
		}
		wg.Go(func() {
			results[i], errs[i] = svc.ConnectLocalAppCharacterSource(ctx, &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: source.SourceRef, RequestId: "first"})
		})
	}
	wg.Wait()
	refs, err := svc.ListOwnedActiveLocalAgents(t.Context(), source.Context.OwnerUserId)
	if err != nil || len(refs) != 1 {
		t.Fatalf("expected one partner: %v %v (call errors %v)", refs, err, errs)
	}
	for i, result := range results {
		if errs[i] != nil || result.GetPartner().GetAgentHandle() != mintLocalAppAgentHandle(callers[i], refs[0].LocalAgentID) ||
			result.GetPartner().GetAgentBinding() != MintLocalAppAgentBinding(callers[i], refs[0].LocalAgentID) {
			t.Fatalf("caller %d received the wrong session reference: %v %v", i, result, errs[i])
		}
	}
	if results[0].Created == results[1].Created {
		t.Fatalf("expected one create and one reuse: %v", results)
	}
}

func TestCharacterAcquisitionRequiresSeparateDomainAndCurrentCommitScope(t *testing.T) {
	svc, issuer, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	_, source := realmSourceMaterializationServiceTestRequest(t, "world-character", "source")
	decision := localAppReferenceDecision(0x31, source.Context.OwnerUserId)
	request := &runtimev1.ConnectLocalAppCharacterSourceRequest{SourceRef: source.SourceRef, RequestId: "denied"}
	if _, err := svc.ConnectLocalAppCharacterSource(accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision), request); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("interaction access acquired partner: %v", err)
	}
	assertRealmSourceMaterializationIssuerCalls(t, issuer, 0, 0, 0)
	decision.AccountGeneration = 1
	fence := discoveryFence{decision: decision, denyCommit: true}
	svc.localAppIngressRevalidator = fence
	ctx, _ := fence.AuthorizeLocalAppIngress(context.Background(), localappop.IngressCharacterSourceConnect)
	if _, err := svc.ConnectLocalAppCharacterSource(ctx, request); err == nil {
		t.Fatal("revoked acquisition succeeded")
	}
	refs, err := svc.ListOwnedActiveLocalAgents(context.Background(), decision.AccountID)
	if err != nil || len(refs) != 0 {
		t.Fatalf("revoked acquisition published: %v %v", refs, err)
	}
}
