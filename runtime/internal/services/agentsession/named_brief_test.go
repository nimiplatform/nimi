package agentsession

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

type multiDeltaOverviewStream struct {
	grpc.ServerStream
	ctx    context.Context
	mu     sync.Mutex
	deltas []*runtimev1.SessionOverviewDelta
	notify chan struct{}
}

func (s *multiDeltaOverviewStream) Context() context.Context     { return s.ctx }
func (s *multiDeltaOverviewStream) SetHeader(metadata.MD) error  { return nil }
func (s *multiDeltaOverviewStream) SendHeader(metadata.MD) error { return nil }
func (s *multiDeltaOverviewStream) SetTrailer(metadata.MD)       {}
func (s *multiDeltaOverviewStream) Send(d *runtimev1.SessionOverviewDelta) error {
	s.mu.Lock()
	s.deltas = append(s.deltas, d)
	s.mu.Unlock()
	select {
	case s.notify <- struct{}{}:
	default:
	}
	return nil
}

func (s *multiDeltaOverviewStream) snapshot() []*runtimev1.SessionOverviewDelta {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*runtimev1.SessionOverviewDelta, len(s.deltas))
	copy(out, s.deltas)
	return out
}

func TestPCWorkHandoffSelectionIsAccountScopedAndCheckedAtCommit(t *testing.T) {
	type ownerKey struct{}
	owner := func(id string) context.Context { return context.WithValue(context.Background(), ownerKey{}, id) }
	operator := owner("acct-1")
	captured, release := make(chan struct{}), make(chan struct{})
	a := InstalledPCWorkReceiver{Subject: "installed-a", Projection: &runtimev1.PcWorkHandoffReceiver{AppId: "example.one", DisplayName: "Work", ActivitySourceRef: "src_a", LaunchSelector: []byte("launch-a")}}
	b := InstalledPCWorkReceiver{Subject: "installed-b", Projection: &runtimev1.PcWorkHandoffReceiver{AppId: "example.one", DisplayName: "Work", ActivitySourceRef: "src_b", LaunchSelector: []byte("launch-b")}}
	var block sync.Once
	svc := newStage2Service(t, Options{
		PCWorkOwner: func(ctx context.Context) (string, bool) { id, ok := ctx.Value(ownerKey{}).(string); return id, ok },
		PCWorkReceivers: func(_ context.Context, _, subject string) ([]InstalledPCWorkReceiver, error) {
			switch subject {
			case "":
				return []InstalledPCWorkReceiver{a, b}, nil
			case a.Subject:
				block.Do(func() { close(captured); <-release })
				return []InstalledPCWorkReceiver{a}, nil
			case b.Subject:
				return []InstalledPCWorkReceiver{b}, nil
			default:
				return nil, nil
			}
		},
	})
	set := func(ctx context.Context, selector []byte) error {
		_, err := svc.SetPcWorkHandoffReceiver(ctx, &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: selector})
		return err
	}
	sender := testCallerCtx("nimi.zhiyu", "sender", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
	if err := set(sender, a.Projection.LaunchSelector); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("non-owner selected receiver: %v", err)
	}
	if err := set(operator, a.Projection.LaunchSelector); err != nil {
		t.Fatal(err)
	}
	other, err := svc.GetPcWorkHandoffReceiver(owner("other-account"), &runtimev1.GetPcWorkHandoffReceiverRequest{})
	if err != nil || other.Selected != nil || len(other.Candidates) != 2 {
		t.Fatalf("another account inherited the selection: %v, %v", other, err)
	}
	result := make(chan error, 1)
	go func() {
		_, err := svc.RouteAndSubmitInput(sender, &runtimev1.RouteAndSubmitInputRequest{AgentHandle: "agent-a", RequestId: "while-changing", EntrySurface: "pc_work_handoff", HandoffBriefText: "Review the draft.", ConfirmedHandoffReceiverRef: proto.String("src_a")})
		result <- err
	}()
	select {
	case <-captured:
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("route did not resolve the selected installation")
	}
	err = set(operator, b.Projection.LaunchSelector)
	close(release)
	if err != nil {
		t.Fatal(err)
	}
	if err := <-result; status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("route committed after its receiver changed: %v", err)
	}
	// The two installations have the same app ID and display name. Changing
	// the selection before the request starts must also invalidate consent.
	read := testCallerCtx("nimi.zhiyu", "sender", DomainAgentLocal, localappop.OperationAgentSessionHandoffReceiverGet)
	preview, err := svc.GetSelectedPcWorkHandoffReceiver(read, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{})
	if err != nil || preview.GetSelected().GetDisplayName() != "Work" || preview.GetSelected().GetActivitySourceRef() != "src_b" || len(preview.GetSelected().GetLaunchSelector()) != 0 {
		t.Fatalf("sender preview: %v, %v", preview, err)
	}
	if _, err := svc.GetPcWorkHandoffReceiver(read, &runtimev1.GetPcWorkHandoffReceiverRequest{}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("sender requested management candidates: %v", err)
	}
	// A general inbox can also promote into PC work without an editable brief.
	var promoted *runtimev1.RouteAndSubmitInputResponse
	for _, id := range []string{"one", "two", "three", "four"} {
		promoted, err = svc.RouteAndSubmitInput(sender, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle: "agent-inbox", RequestId: id, Text: "Question " + id,
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if promoted.GetSessionKind() != "pc_work" || promoted.GetHandoffReceiver().GetActivitySourceRef() != "src_b" || len(promoted.GetHandoffReceiver().GetLaunchSelector()) != 0 {
		t.Fatalf("promotion returned the wrong receiver or management access: %v", promoted)
	}
	for _, ref := range []string{"", "src_a"} {
		_, err := svc.RouteAndSubmitInput(sender, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle: "agent-a", RequestId: "not-confirmed", EntrySurface: "pc_work_handoff",
			HandoffBriefText: "Review the draft.", ConfirmedHandoffReceiverRef: proto.String(ref),
		})
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AGENT_SESSION_CONFLICT {
			t.Fatalf("unconfirmed installation accepted for %q: %v", ref, err)
		}
	}
	if err := set(operator, nil); err != nil {
		t.Fatal(err)
	}
	senderScope := preview.GetSenderScopeRef()
	preview, err = svc.GetSelectedPcWorkHandoffReceiver(read, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{})
	if err != nil || preview.GetSelected() != nil || senderScope == "" || preview.GetSenderScopeRef() != senderScope {
		t.Fatalf("cleared receiver still offered for confirmation: %v, %v", preview, err)
	}
	current, err := svc.GetPcWorkHandoffReceiver(operator, &runtimev1.GetPcWorkHandoffReceiverRequest{})
	if err != nil || current.Selected != nil {
		t.Fatalf("clearing selection: %v, %v", current, err)
	}
}

func TestReceiverLossDuringSubmitDoesNotRevokeSender(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want runtimev1.ReasonCode
	}{
		{"removed", nil, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT},
		{"unavailable", errors.New("read failed"), runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE},
	} {
		t.Run(tc.name, func(t *testing.T) {
			receiver := InstalledPCWorkReceiver{Subject: "receiver", Projection: &runtimev1.PcWorkHandoffReceiver{
				AppId: "app.work", ActivitySourceRef: "src_receiver", LaunchSelector: []byte("launch"),
			}}
			checked := false
			svc := newStage2Service(t, Options{
				PCWorkOwner: func(context.Context) (string, bool) { return "acct-1", true },
				PCWorkReceivers: func(_ context.Context, _, exact string) ([]InstalledPCWorkReceiver, error) {
					if exact != "" {
						if checked {
							return nil, tc.err
						}
						checked = true
					}
					return []InstalledPCWorkReceiver{receiver}, nil
				},
			})
			if _, err := svc.SetPcWorkHandoffReceiver(t.Context(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: receiver.Projection.LaunchSelector}); err != nil {
				t.Fatal(err)
			}
			caller := testCallerCtx("app.writer", "sender", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
			_, err := svc.RouteAndSubmitInput(caller, &runtimev1.RouteAndSubmitInputRequest{
				AgentHandle: "agent", RequestId: "brief", HandoffBriefText: "Review this draft.",
				ConfirmedHandoffReceiverRef: proto.String(receiver.Projection.ActivitySourceRef),
			})
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != tc.want {
				t.Fatalf("receiver loss: got %v, want %v", err, tc.want)
			}
		})
	}
}

func TestHandoffDraftScopeSurvivesRenewalOnlyWithinTheSameAdmission(t *testing.T) {
	svc := newStage2Service(t, Options{})
	decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(testCallerCtx("app.writer", "sender", DomainAgentLocal, localappop.OperationAgentSessionHandoffReceiverGet))
	scope := func(d accountservice.LocalAppCallerDecision) string {
		ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), d)
		res, err := svc.GetSelectedPcWorkHandoffReceiver(ctx, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{})
		if err != nil || res.GetSenderScopeRef() == "" {
			t.Fatalf("draft scope unavailable: %v", err)
		}
		return res.GetSenderScopeRef()
	}
	original := scope(decision)
	decision.ExpiresAt = decision.ExpiresAt.Add(time.Hour)
	if scope(decision) != original {
		t.Fatal("renewal lost draft")
	}
	for _, change := range []func(*accountservice.LocalAppCallerDecision){
		func(d *accountservice.LocalAppCallerDecision) { d.AccountID = "other-account" },
		func(d *accountservice.LocalAppCallerDecision) { d.AccountGeneration++ },
		func(d *accountservice.LocalAppCallerDecision) { d.RegisteredAppSubject = "other-install" },
		func(d *accountservice.LocalAppCallerDecision) { d.DeclarationGeneration++ },
		func(d *accountservice.LocalAppCallerDecision) { d.SourceGeneration++ },
		func(d *accountservice.LocalAppCallerDecision) { d.RuntimeBootEpoch[0]++ },
	} {
		other := decision
		change(&other)
		if scope(other) == original {
			t.Fatal("draft visible to a different admission")
		}
	}
}

func TestNamedBriefResolutionRefusalAndExactRecipientDelivery(t *testing.T) {
	var (
		mu            sync.Mutex
		validSubjects = map[string]bool{}
	)

	var milestones []SessionMilestone
	var milestoneMu sync.Mutex

	svc := newStage2Service(t, Options{
		PCWorkOwner: func(ctx context.Context) (string, bool) {
			_, sender := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
			return "acct-1", !sender
		},
		PCWorkReceivers: func(_ context.Context, _, exact string) ([]InstalledPCWorkReceiver, error) {
			mu.Lock()
			defer mu.Unlock()
			var result []InstalledPCWorkReceiver
			for subject, valid := range validSubjects {
				if valid && (exact == "" || exact == subject) {
					appID := "nimi.harness"
					if subject == "subj-other-install" {
						appID = "example.work-receiver"
					}
					result = append(result, InstalledPCWorkReceiver{Subject: subject, Projection: &runtimev1.PcWorkHandoffReceiver{AppId: appID, ActivitySourceRef: "src_" + subject, LaunchSelector: []byte(subject)}})
				}
			}
			return result, nil
		},
		ReadSetQualifier: func(context.Context, string, string, string, int64) (bool, int64, error) {
			return true, 1, nil
		},
		BodyStepExecutor: func(_ context.Context, _ BodyStepExecutionInput, emitter BodyStepEmitter) (BodyStepExecutionResult, error) {
			_ = emitter.SendTextDelta("ok")
			return BodyStepExecutionResult{
				FinishReason:  "stop",
				AssistantText: "ok",
			}, nil
		},
		MilestoneHook: func(_ context.Context, m SessionMilestone) error {
			milestoneMu.Lock()
			milestones = append(milestones, m)
			milestoneMu.Unlock()
			return nil
		},
	})

	zhiyuRouteCtx := testCallerCtx("nimi.zhiyu", "subj-zhiyu-1", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)

	// 1. Missing Harness recipient -> fail closed, no unbound brief accepted.
	_, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:      "agent-xiaoman",
		RequestId:        "req-missing-harness",
		Text:             "帮我整理机密方案",
		HandoffBriefText: "目标：整理机密方案\n要点：\n- 私密词：苍穹玉兰",
		EntrySurface:     "pc_work_handoff",
		TrustTierHint:    "trusted",
	})
	if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected FailedPrecondition when Harness unavailable, got %v", err)
	}

	// 2. Installing an eligible recipient does not select it.
	mu.Lock()
	validSubjects["subj-other-install"] = true
	mu.Unlock()
	_, err = svc.RouteAndSubmitInput(zhiyuRouteCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:      "agent-xiaoman",
		RequestId:        "req-ambig-harness",
		Text:             "帮我整理机密方案",
		HandoffBriefText: "目标：整理机密方案",
		EntrySurface:     "pc_work_handoff",
		TrustTierHint:    "trusted",
	})
	if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected FailedPrecondition with no selected installation, got %v", err)
	}

	// 3. Over-budget brief (>4000 runes) -> fail closed InvalidArgument.
	mu.Lock()
	validSubjects["subj-harness-orig"] = true
	mu.Unlock()
	if _, err := svc.SetPcWorkHandoffReceiver(context.Background(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte("subj-harness-orig")}); err != nil {
		t.Fatal(err)
	}

	_, err = svc.RouteAndSubmitInput(zhiyuRouteCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:      "agent-xiaoman",
		RequestId:        "req-over-budget",
		Text:             "超长测试",
		HandoffBriefText: strings.Repeat("密", MaxHandoffBriefRunes+1),
		EntrySurface:     "pc_work_handoff",
		TrustTierHint:    "trusted",
	})
	if status.Code(err) != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument on over-budget brief, got %v", err)
	}

	// 4. Another PC Body app is online while original Harness is offline.
	//    Handoff MUST queue DEFERRED_BODY_OFFLINE and NEVER deliver to the other PC Body app!
	otherRegCtx := testCallerCtx("com.other.pcbody", "subj-other-pc", DomainAgentBodyPC, localappop.OperationAgentBodyPCRegister)
	otherReg, err := svc.RegisterBodyCarrier(otherRegCtx, &runtimev1.RegisterBodyCarrierRequest{
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		InstanceId:          "other-inst",
	})
	if err != nil {
		t.Fatalf("other pc body register failed: %v", err)
	}

	privateTerm := "苍穹玉兰密钥"
	confirmedBrief := "目标：整理春季发布会桌面文档\n核心要点：\n- 私密代号：" + privateTerm
	originalInput := &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:                 "agent-xiaoman",
		RequestId:                   "req-named-brief-1",
		Text:                        "整理春季发布会桌面文档 " + privateTerm,
		HandoffBriefText:            confirmedBrief,
		ConfirmedHandoffReceiverRef: proto.String("src_subj-harness-orig"),
		EntrySurface:                "pc_work_handoff",
		TrustTierHint:               "trusted",
	}
	handoffResp, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, originalInput)
	if err != nil {
		t.Fatalf("named brief submission failed: %v", err)
	}
	if handoffResp.GetOutcome() != runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_DEFERRED_BODY_OFFLINE {
		t.Fatalf("expected DEFERRED_BODY_OFFLINE while bound Harness is offline, got %v", handoffResp.GetOutcome())
	}
	handoffRef := handoffResp.GetResolvedWorkSessionRef()
	outboxID := handoffResp.GetOutboxId()
	if handoffRef == "" || outboxID == "" {
		t.Fatalf("expected valid session ref and outbox id, got %+v", handoffResp)
	}

	if handoffResp.GetHandoffReceiver().GetAppId() != "nimi.harness" {
		t.Fatalf("first receiver: %v", handoffResp.GetHandoffReceiver())
	}
	if _, err := svc.SetPcWorkHandoffReceiver(context.Background(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte("subj-other-install")}); err != nil {
		t.Fatal(err)
	}
	nextInput := proto.Clone(originalInput).(*runtimev1.RouteAndSubmitInputRequest)
	nextInput.ConfirmedHandoffReceiverRef = proto.String("src_subj-other-install")
	if _, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, nextInput); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("reused request ID with a different recipient: %v", err)
	}
	nextInput.RequestId = "different-receiver"
	next, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, nextInput)
	if err != nil || next.GetHandoffReceiver().GetAppId() != "example.work-receiver" {
		t.Fatalf("new selection: %v, %v", next, err)
	}
	replayed, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, originalInput)
	if err != nil || !replayed.GetDeduplicated() || replayed.GetResolvedWorkSessionRef() != handoffRef || replayed.GetHandoffReceiver().GetActivitySourceRef() != "src_subj-harness-orig" || len(replayed.GetHandoffReceiver().GetLaunchSelector()) != 0 {
		t.Fatalf("replayed submission changed recipient: %v, %v", replayed, err)
	}
	// Verify other PC Body app gets 0 intents on SubscribeBodyOutbox, cannot ACK, BodyStep, or ReportProjection!
	subCtx, subCancel := context.WithTimeout(
		testCallerCtx("com.other.pcbody", "subj-other-pc", DomainAgentBodyPC, localappop.OperationAgentBodyPCOutboxSubscribe),
		120*time.Millisecond,
	)
	otherOutboxStream := &fakeOutboxStream{ctx: subCtx, cancel: subCancel}
	_ = svc.SubscribeBodyOutbox(&runtimev1.SubscribeBodyOutboxRequest{
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          otherReg.GetLeaseEpoch(),
	}, otherOutboxStream)
	if len(otherOutboxStream.events) != 0 {
		t.Fatalf("unrelated PC Body app received restricted handoff outbox: %+v", otherOutboxStream.events)
	}
	otherAckCtx := testCallerCtx("com.other.pcbody", "subj-other-pc", DomainAgentBodyPC, localappop.OperationAgentBodyPCOutboxAck)
	if _, err := svc.AckBodyOutbox(otherAckCtx, &runtimev1.AckBodyOutboxRequest{
		OutboxId:            outboxID,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          otherReg.GetLeaseEpoch(),
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("expected PermissionDenied for other PC Body ACK, got %v", err)
	}
	otherStepCtx := testCallerCtx("com.other.pcbody", "subj-other-pc", DomainAgentBodyPC, localappop.OperationAgentBodyPCStepStream)
	if err := svc.StreamLocalAgentBodyStep(&runtimev1.StreamLocalAgentBodyStepRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          otherReg.GetLeaseEpoch(),
		WorkingMessages: []*runtimev1.BodyWorkingMessage{
			{Role: "user", OutboxId: outboxID, ContentJson: `"hi"`},
		},
	}, &fakeBodyStepStream{ctx: otherStepCtx}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("expected PermissionDenied for other PC Body step, got %v", err)
	}
	otherProjCtx := testCallerCtx("com.other.pcbody", "subj-other-pc", DomainAgentBodyPC, localappop.OperationAgentBodyPCProjectionReport)
	if _, err := svc.ReportBodySessionProjection(otherProjCtx, &runtimev1.ReportBodySessionProjectionRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          otherReg.GetLeaseEpoch(),
		ProjectionSeq:       1,
		Status:              "running",
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("expected PermissionDenied for other PC Body projection, got %v", err)
	}

	// Unregister other PC Body app so another Harness registration can bind os.pc.workspace.
	otherUnregCtx := testCallerCtx("com.other.pcbody", "subj-other-pc", DomainAgentBodyPC, localappop.OperationAgentBodyPCUnregister)
	_, _ = svc.UnregisterBodyCarrier(otherUnregCtx, &runtimev1.UnregisterBodyCarrierRequest{
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          otherReg.GetLeaseEpoch(),
	})

	// 5. Same app_id (nimi.harness) re-registered under a NEW subject MUST NOT receive the old subject's brief!
	mu.Lock()
	validSubjects["subj-harness-rereg"] = true
	mu.Unlock()
	reregCtx := testCallerCtx("nimi.harness", "subj-harness-rereg", DomainAgentBodyPC, localappop.OperationAgentBodyPCRegister)
	rereg, err := svc.RegisterBodyCarrier(reregCtx, &runtimev1.RegisterBodyCarrierRequest{
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		InstanceId:          "rereg-inst",
	})
	if err != nil {
		t.Fatalf("reregistered harness register failed: %v", err)
	}
	if len(rereg.GetPendingIntents()) != 0 {
		t.Fatalf("re-registered same app_id with new subject received original brief: %+v", rereg.GetPendingIntents())
	}
	reregAckCtx := testCallerCtx("nimi.harness", "subj-harness-rereg", DomainAgentBodyPC, localappop.OperationAgentBodyPCOutboxAck)
	if _, err := svc.AckBodyOutbox(reregAckCtx, &runtimev1.AckBodyOutboxRequest{
		OutboxId:            outboxID,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          rereg.GetLeaseEpoch(),
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("expected PermissionDenied for re-registered Harness subject ACK, got %v", err)
	}
	reregUnregCtx := testCallerCtx("nimi.harness", "subj-harness-rereg", DomainAgentBodyPC, localappop.OperationAgentBodyPCUnregister)
	_, _ = svc.UnregisterBodyCarrier(reregUnregCtx, &runtimev1.UnregisterBodyCarrierRequest{
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          rereg.GetLeaseEpoch(),
	})

	// 6. Original bound Harness subject (subj-harness-orig) comes online -> receives exact edited brief!
	origRegCtx := testCallerCtx("nimi.harness", "subj-harness-orig", DomainAgentBodyPC, localappop.OperationAgentBodyPCRegister)
	origReg, err := svc.RegisterBodyCarrier(origRegCtx, &runtimev1.RegisterBodyCarrierRequest{
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		InstanceId:          "orig-inst",
	})
	if err != nil {
		t.Fatalf("original harness register failed: %v", err)
	}
	if len(origReg.GetPendingIntents()) != 1 {
		t.Fatalf("expected exactly 1 pending intent for original bound Harness, got %d", len(origReg.GetPendingIntents()))
	}
	var payloadObj map[string]any
	if err := json.Unmarshal([]byte(origReg.GetPendingIntents()[0].GetPayloadJson()), &payloadObj); err != nil {
		t.Fatalf("unmarshal intent payload: %v", err)
	}
	if got, _ := payloadObj["handoffBriefText"].(string); got != confirmedBrief {
		t.Fatalf("expected exact confirmed edited brief %q, got %q", confirmedBrief, got)
	}

	// Original Harness ACKs outbox and reports projection + milestone.
	origAckCtx := testCallerCtx("nimi.harness", "subj-harness-orig", DomainAgentBodyPC, localappop.OperationAgentBodyPCOutboxAck)
	ackResp, err := svc.AckBodyOutbox(origAckCtx, &runtimev1.AckBodyOutboxRequest{
		OutboxId:            outboxID,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          origReg.GetLeaseEpoch(),
	})
	if err != nil || !ackResp.GetAcked() {
		t.Fatalf("original bound Harness ACK failed: resp=%+v err=%v", ackResp, err)
	}

	origProjCtx := testCallerCtx("nimi.harness", "subj-harness-orig", DomainAgentBodyPC, localappop.OperationAgentBodyPCProjectionReport)
	projResp, err := svc.ReportBodySessionProjection(origProjCtx, &runtimev1.ReportBodySessionProjectionRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          origReg.GetLeaseEpoch(),
		ProjectionSeq:       1,
		Status:              "running",
		Title:               "春季发布会秘密标题 " + privateTerm,
		WorkspaceRoot:       "/secret/workspace/" + privateTerm,
		LatestReceiptJson:   `{"detail":"含私密摘要 ` + privateTerm + `"}`,
		MilestoneKind:       "completed",
		DeliverablePaths:    []string{"/secret/" + privateTerm + ".md"},
		PendingAttention: &runtimev1.PendingAttentionInput{
			AttentionId:   "att-secret-1",
			AttentionKind: "approval_needed",
			SummaryJson:   `{"prompt":"确认写入 ` + privateTerm + `"}`,
		},
	})
	if err != nil || !projResp.GetApplied() {
		t.Fatalf("original bound Harness projection failed: resp=%+v err=%v", projResp, err)
	}

	// Verify milestone sent to Cognition is strictly content-free (empty TopicSummary & Deliverables)!
	milestoneMu.Lock()
	if len(milestones) != 1 {
		milestoneMu.Unlock()
		t.Fatalf("expected 1 milestone delivery, got %d", len(milestones))
	}
	if milestones[0].TopicSummary != "" || len(milestones[0].Deliverables) != 0 {
		m := milestones[0]
		milestoneMu.Unlock()
		t.Fatalf("restricted handoff milestone leaked brief content: %+v", m)
	}
	milestoneMu.Unlock()

	// 7. Revoke original Harness subject -> subsequent BodyStep / Projection / SideEffect / Outbox all fail closed!
	mu.Lock()
	validSubjects["subj-harness-orig"] = false
	mu.Unlock()
	if _, err := svc.ReportBodySessionProjection(origProjCtx, &runtimev1.ReportBodySessionProjectionRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          origReg.GetLeaseEpoch(),
		ProjectionSeq:       2,
		Status:              "completed",
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("revoked original Harness must be denied ReportBodySessionProjection, got %v", err)
	}
	origStepCtx := testCallerCtx("nimi.harness", "subj-harness-orig", DomainAgentBodyPC, localappop.OperationAgentBodyPCStepStream)
	if err := svc.StreamLocalAgentBodyStep(&runtimev1.StreamLocalAgentBodyStepRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          origReg.GetLeaseEpoch(),
	}, &fakeBodyStepStream{ctx: origStepCtx}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("revoked original Harness must be denied StreamLocalAgentBodyStep, got %v", err)
	}
	origSideCtx := testCallerCtx("nimi.harness", "subj-harness-orig", DomainAgentBodyPC, localappop.OperationAgentBodyPCSideEffectAuthorize)
	sideResp, err := svc.AuthorizeBodySideEffect(origSideCtx, &runtimev1.AuthorizeBodySideEffectRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-pc-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          origReg.GetLeaseEpoch(),
		CallId:              "call-1",
		ToolName:            "write_file",
		ActionKind:          "file_write",
		PayloadHash:         "abc",
	})
	if err != nil || sideResp.GetAuthorized() || sideResp.GetDenyReason() != "named_recipient_unauthorized" {
		t.Fatalf("revoked original Harness must be denied side effect, got resp=%+v err=%v", sideResp, err)
	}
}

func TestNamedBriefOverviewOnlyIsolationSearchWatchAndRecall(t *testing.T) {
	ctx := context.Background()
	svc := newStage2Service(t, Options{
		PCWorkOwner: func(context.Context) (string, bool) { return "acct-1", true },
		PCWorkReceivers: func(_ context.Context, _, exact string) ([]InstalledPCWorkReceiver, error) {
			if exact != "" && exact != "subj-harness-1" {
				return nil, nil
			}
			return []InstalledPCWorkReceiver{{Subject: "subj-harness-1", Projection: &runtimev1.PcWorkHandoffReceiver{AppId: "nimi.harness", ActivitySourceRef: "src_one", LaunchSelector: []byte("installed-1")}}}, nil
		},
	})

	if _, err := svc.SetPcWorkHandoffReceiver(context.Background(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte("installed-1")}); err != nil {
		t.Fatal(err)
	}
	// Register Harness so handoff is online.
	hRegCtx := testCallerCtx("nimi.harness", "subj-harness-1", DomainAgentBodyPC, localappop.OperationAgentBodyPCRegister)
	hReg, err := svc.RegisterBodyCarrier(hRegCtx, &runtimev1.RegisterBodyCarrierRequest{
		DeviceId:            "dev-1",
		CapabilityNamespace: DefaultPCNamespace,
		InstanceId:          "h-1",
	})
	if err != nil {
		t.Fatalf("harness register: %v", err)
	}

	// Create 1 normal PC work session + 1 named restricted handoff session sharing a common term ("方案")
	// plus a unique private word ("碧玺密语") in the handoff.
	normalRouteCtx := testCallerCtxWithDomains("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit, DomainAgentLocal, DomainAgentSessionManage)
	normResp, err := svc.RouteAndSubmitInput(normalRouteCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:  "agent-xiaoman",
		RequestId:    "req-norm-1",
		Text:         "公开迭代方案梳理",
		EntrySurface: "pc_work",
	})
	if err != nil {
		t.Fatalf("normal session route: %v", err)
	}
	normRef := normResp.GetResolvedWorkSessionRef()

	privateWord := "碧玺密语"
	zhiyuRouteCtx := testCallerCtx("nimi.zhiyu", "subj-zhiyu", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
	handoffResp, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:                 "agent-xiaoman",
		RequestId:                   "req-handoff-priv-1",
		ConfirmedHandoffReceiverRef: proto.String("src_one"),
		Text:                        "私密方案 " + privateWord,
		HandoffBriefText:            "目标：整理 " + privateWord + " 私密方案文档",
		EntrySurface:                "pc_work_handoff",
		TrustTierHint:               "trusted",
	})
	if err != nil {
		t.Fatalf("handoff route: %v", err)
	}
	handoffRef := handoffResp.GetResolvedWorkSessionRef()

	// Even the sender must confirm a new task instead of silently carrying
	// the original title or history into an unrestricted session.
	splitCtx := testCallerCtx("nimi.zhiyu", "subj-zhiyu", DomainAgentLocal, localappop.OperationAgentSessionSplitRedirect)
	if _, err := svc.SplitOrRedirectInput(splitCtx, &runtimev1.SplitOrRedirectInputRequest{
		SourceWorkSessionRef: handoffRef, RequestId: "split-private", TargetSessionKind: "general_inbox",
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("split a restricted brief: %v", err)
	}
	if _, err := svc.RouteAndSubmitInput(zhiyuRouteCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle: "agent-xiaoman", RequestId: "promote-private", CardSourceSessionRef: handoffRef, Text: "New task",
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("promoted a restricted brief: %v", err)
	}

	updateCtx := testCallerCtxWithDomains("com.third.overview", "subj-overview", DomainAgentLocal, localappop.OperationAgentSessionUpdate, DomainAgentSessionManage, DomainAgentLocal)
	title := "relabel restricted work"
	if _, err := svc.UpdateSession(updateCtx, &runtimev1.UpdateSessionRequest{WorkSessionRef: handoffRef, Title: &title}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("restricted content was mutable through overview access: %v", err)
	}

	// Start WatchSessionOverview for an overview-only App BEFORE projection update to test both baseline AND live delta.
	watchCtx, watchCancel := context.WithCancel(
		testCallerCtxWithDomains("com.third.overview", "subj-overview", DomainAgentSessionManage, localappop.OperationAgentSessionOverviewWatch, DomainAgentSessionManage, DomainAgentLocal),
	)
	defer watchCancel()
	overviewStream := &multiDeltaOverviewStream{ctx: watchCtx, notify: make(chan struct{}, 8)}
	watchDone := make(chan error, 1)
	go func() {
		watchDone <- svc.WatchSessionOverview(&runtimev1.WatchSessionOverviewRequest{AgentHandle: "agent-xiaoman"}, overviewStream)
	}()

	select {
	case <-overviewStream.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for overview baseline delta")
	}

	// Harness updates status + title + receipt + pending attention with privateWord.
	hProjCtx := testCallerCtx("nimi.harness", "subj-harness-1", DomainAgentBodyPC, localappop.OperationAgentBodyPCProjectionReport)
	if _, err := svc.ReportBodySessionProjection(hProjCtx, &runtimev1.ReportBodySessionProjectionRequest{
		WorkSessionRef:      handoffRef,
		DeviceId:            "dev-1",
		CapabilityNamespace: DefaultPCNamespace,
		LeaseEpoch:          hReg.GetLeaseEpoch(),
		ProjectionSeq:       1,
		Status:              "waiting_approval",
		Title:               "更新后的 " + privateWord,
		WorkspaceRoot:       "/private/" + privateWord,
		LatestReceiptJson:   `{"note":"` + privateWord + `"}`,
		PendingAttention: &runtimev1.PendingAttentionInput{
			AttentionId:   "att-watch-1",
			AttentionKind: "approval_needed",
			SummaryJson:   `{"secret":"` + privateWord + `"}`,
		},
	}); err != nil {
		t.Fatalf("harness projection: %v", err)
	}

	select {
	case <-overviewStream.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for live overview delta")
	}
	watchCancel()
	if err := <-watchDone; err != nil && !errors.Is(err, context.Canceled) {
		t.Fatalf("stop overview watcher: %v", err)
	}

	// Inspect BOTH baseline & live deltas delivered to overview-only App:
	// Authorized status MUST be visible, private content MUST be completely redacted!
	deltas := overviewStream.snapshot()
	if len(deltas) < 2 {
		t.Fatalf("expected baseline + live delta, got %d", len(deltas))
	}
	sawLiveStatus := false
	for _, delta := range deltas {
		for _, rec := range delta.GetUpsertedSessions() {
			if rec.GetWorkSessionRef() == handoffRef {
				if rec.GetTitle() != "" || rec.GetWorkspaceRoot() != "" || rec.GetLatestReceiptJson() != "{}" {
					t.Fatalf("overview-only WatchSessionOverview leaked restricted content: %+v", rec)
				}
				if rec.GetStatus() == "waiting_approval" {
					sawLiveStatus = true
				}
			}
		}
		for _, att := range delta.GetAttentionItems() {
			if att.GetWorkSessionRef() == handoffRef && strings.Contains(att.GetSummaryJson(), privateWord) {
				t.Fatalf("overview-only WatchSessionOverview leaked restricted attention summary: %+v", att)
			}
		}
	}
	if !sawLiveStatus {
		t.Fatalf("overview-only WatchSessionOverview did not deliver authorized waiting_approval status")
	}

	// Overview-only App ListSessions without search -> sees BOTH sessions, restricted one content-free.
	ovListCtx := testCallerCtxWithDomains("com.third.overview", "subj-overview", DomainAgentSessionManage, localappop.OperationAgentSessionList, DomainAgentSessionManage, DomainAgentLocal)
	listAll, err := svc.ListSessions(ovListCtx, &runtimev1.ListSessionsRequest{AgentHandle: "agent-xiaoman"})
	if err != nil {
		t.Fatalf("overview ListSessions: %v", err)
	}
	if listAll.GetTotalVisibleCount() != 2 {
		t.Fatalf("expected 2 visible sessions in overview, got %d", listAll.GetTotalVisibleCount())
	}
	for _, item := range listAll.GetItems() {
		if item.GetWorkSessionRef() == handoffRef {
			if item.GetStatus() != "waiting_approval" || item.GetTitle() != "" || item.GetLatestReceiptJson() != "{}" || item.GetWorkspaceRoot() != "" {
				t.Fatalf("overview ListSessions must show authorized status without content: %+v", item)
			}
		}
	}

	// Overview-only App ListSessions searching private word -> 0 hits, TotalVisibleCount == 0!
	listPriv, err := svc.ListSessions(ovListCtx, &runtimev1.ListSessionsRequest{
		AgentHandle: "agent-xiaoman",
		SearchQuery: privateWord,
	})
	if err != nil {
		t.Fatalf("overview private search: %v", err)
	}
	if listPriv.GetTotalVisibleCount() != 0 || len(listPriv.GetItems()) != 0 {
		t.Fatalf("private search leaked restricted session to overview-only app: count=%d items=%+v", listPriv.GetTotalVisibleCount(), listPriv.GetItems())
	}

	// Overview-only App searching shared word "方案" -> ONLY matches normal session (count == 1)!
	listShared, err := svc.ListSessions(ovListCtx, &runtimev1.ListSessionsRequest{
		AgentHandle: "agent-xiaoman",
		SearchQuery: "方案",
	})
	if err != nil {
		t.Fatalf("overview shared search: %v", err)
	}
	if listShared.GetTotalVisibleCount() != 1 || len(listShared.GetItems()) != 1 || listShared.GetItems()[0].GetWorkSessionRef() != normRef {
		t.Fatalf("shared search must exclude restricted session from count/results for overview-only app: count=%d items=%+v", listShared.GetTotalVisibleCount(), listShared.GetItems())
	}

	// Overview-only App GetSession(IncludeRecentEvents=true) -> content-free record, no events.
	ovGetCtx := testCallerCtxWithDomains("com.third.overview", "subj-overview", DomainAgentSessionManage, localappop.OperationAgentSessionGet, DomainAgentSessionManage, DomainAgentLocal)
	getResp, err := svc.GetSession(ovGetCtx, &runtimev1.GetSessionRequest{
		WorkSessionRef:      handoffRef,
		IncludeRecentEvents: true,
	})
	if err != nil {
		t.Fatalf("overview GetSession: %v", err)
	}
	if getResp.GetWorkSessionRecord().GetTitle() != "" || getResp.GetWorkSessionRecord().GetLatestReceiptJson() != "{}" || len(getResp.GetRecentEvents()) != 0 {
		t.Fatalf("overview GetSession leaked content: %+v", getResp)
	}

	// Sender (Zhiyu) & Bound Harness CAN still see content!
	zhiyuGetCtx := testCallerCtx("nimi.zhiyu", "subj-zhiyu", DomainAgentLocal, localappop.OperationAgentSessionGet)
	zGet, err := svc.GetSession(zhiyuGetCtx, &runtimev1.GetSessionRequest{WorkSessionRef: handoffRef})
	if err != nil || !strings.Contains(zGet.GetWorkSessionRecord().GetTitle(), privateWord) {
		t.Fatalf("sender Zhiyu should still view its sent handoff content, got resp=%+v err=%v", zGet, err)
	}
	harnessGetCtx := testCallerCtx("nimi.harness", "subj-harness-1", DomainAgentSessionManage, localappop.OperationAgentSessionGet)
	hGet, err := svc.GetSession(harnessGetCtx, &runtimev1.GetSessionRequest{WorkSessionRef: handoffRef})
	if err != nil || !strings.Contains(hGet.GetWorkSessionRecord().GetTitle(), privateWord) {
		t.Fatalf("authorized bound Harness should view handoff content, got resp=%+v err=%v", hGet, err)
	}

	// Cross-session offline recall & eligible slot keys: restricted handoff MUST be excluded even for overview-only/home caller!
	ovDecision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(ovListCtx)
	eligibleSlots, err := svc.EligibleOfflineRecallSlotKeys(ctx, ovDecision, "agent-xiaoman")
	if err != nil {
		t.Fatalf("EligibleOfflineRecallSlotKeys: %v", err)
	}
	for _, slot := range eligibleSlots {
		if slot == "session_ref:"+handoffRef {
			t.Fatalf("restricted handoff slot leaked into EligibleOfflineRecallSlotKeys: %v", eligibleSlots)
		}
	}
	frame, refs, err := svc.BuildOfflineSessionRecallInjection(ctx, ovDecision, "agent-xiaoman", []OfflineRecallPointer{
		{WorkSessionRef: handoffRef, TopicSummary: "legacy " + privateWord, Score: 10},
		{WorkSessionRef: normRef, TopicSummary: "公开迭代方案梳理", Score: 5},
	})
	if err != nil {
		t.Fatalf("BuildOfflineSessionRecallInjection: %v", err)
	}
	if strings.Contains(frame, privateWord) || strings.Contains(frame, handoffRef) {
		t.Fatalf("offline recall frame leaked restricted handoff into model input: %s", frame)
	}
	if len(refs) != 1 || refs[0] != normRef {
		t.Fatalf("expected only normal session ref recalled, got %v", refs)
	}

	t.Run("memory restriction requires a matching live session", func(t *testing.T) {
		const agent = "agent-xiaoman"
		check := func(binding, ref string, wantRestricted bool, wantErr error) {
			t.Helper()
			restricted, err := svc.IsSessionContentRestricted(ctx, binding, ref)
			if restricted != wantRestricted || !errors.Is(err, wantErr) {
				t.Errorf("session restriction for %q / %q = %v, %v, want %v, %v", binding, ref, restricted, err, wantRestricted, wantErr)
			}
		}
		check(agent, normRef, false, nil)
		check(agent, handoffRef, true, nil)
		check(agent, "missing", false, errSessionNotFound)
		check("other-agent", normRef, false, errSessionNotFound)
		check(" ", normRef, false, errSessionNotFound)
		check(agent, "", false, errSessionNotFound)
		if _, err := svc.Store().MarkSessionDeleting(ctx, "acct-1", normRef, time.Now()); err != nil {
			t.Fatal(err)
		}
		check(agent, normRef, false, errSessionNotFound)
		if _, _, err := svc.Store().MarkSessionDeletedAndEnqueuePurge(ctx, "acct-1", normRef, time.Now()); err != nil {
			t.Fatal(err)
		}
		check(agent, normRef, false, errSessionNotFound)
	})
}

func TestPcWorkHandoffReceiverFailsClosedWithoutProvider(t *testing.T) {
	svc, err := Open(Options{
		PCWorkOwner: func(context.Context) (string, bool) { return "acct-1", true },
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() {
		if err := svc.Close(); err != nil {
			t.Errorf("svc.Close: %v", err)
		}
	}()

	if _, err := svc.GetPcWorkHandoffReceiver(context.Background(), &runtimev1.GetPcWorkHandoffReceiverRequest{}); status.Code(err) != codes.Unavailable {
		t.Fatalf("GetPcWorkHandoffReceiver without provider = %v, want Unavailable", err)
	}
	if _, err := svc.SetPcWorkHandoffReceiver(context.Background(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte("sel-1")}); status.Code(err) != codes.Unavailable {
		t.Fatalf("SetPcWorkHandoffReceiver without provider = %v, want Unavailable", err)
	}
}

func TestHomeSplitKeepsTheCommittedReceiverAcrossSelectionChanges(t *testing.T) {
	a := InstalledPCWorkReceiver{Subject: "subject-a", Projection: &runtimev1.PcWorkHandoffReceiver{AppId: "example.a", LaunchSelector: []byte("a")}}
	b := InstalledPCWorkReceiver{Subject: "subject-b", Projection: &runtimev1.PcWorkHandoffReceiver{AppId: "example.b", LaunchSelector: []byte("b")}}
	svc := newStage2Service(t, Options{PCWorkOwner: func(context.Context) (string, bool) { return "acct-1", true },
		PCWorkReceivers: func(_ context.Context, _, subject string) ([]InstalledPCWorkReceiver, error) {
			if subject == "" {
				return []InstalledPCWorkReceiver{a, b}, nil
			}
			for _, r := range []InstalledPCWorkReceiver{a, b} {
				if r.Subject == subject {
					return []InstalledPCWorkReceiver{r}, nil
				}
			}
			return nil, nil
		}})
	selectReceiver := func(r InstalledPCWorkReceiver) {
		if _, err := svc.SetPcWorkHandoffReceiver(t.Context(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: r.Projection.LaunchSelector}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := func(op localappop.Operation) context.Context {
		return testCallerCtx("nimi.desktop", "home", DomainAgentLocal, op)
	}
	selectReceiver(a)
	inbox, err := svc.RouteAndSubmitInput(ctx(localappop.OperationAgentSessionRouteSubmit), &runtimev1.RouteAndSubmitInputRequest{AgentHandle: "agent-1", Text: "question", RequestId: "q", EntrySurface: "home_omni", SelectedCandidateRef: "__general_inbox__"})
	if err != nil {
		t.Fatal(err)
	}
	req := &runtimev1.SplitOrRedirectInputRequest{SourceWorkSessionRef: inbox.ResolvedWorkSessionRef, TargetSessionKind: "pc_work", RequestId: "split"}
	split, err := svc.SplitOrRedirectInput(ctx(localappop.OperationAgentSessionSplitRedirect), req)
	if err != nil || split.GetWorkSessionRecord().GetHandoffReceiver().GetAppId() != a.Projection.AppId {
		t.Fatalf("split receiver: %v %v", split, err)
	}
	row, err := svc.store.GetSession(t.Context(), "acct-1", split.TargetWorkSessionRef)
	if err != nil || row.ContentRestricted {
		t.Fatalf("expected ordinary bound Home task: %v", err)
	}
	for _, receiver := range []InstalledPCWorkReceiver{a, b} {
		caller := accountservice.LocalAppCallerDecision{AccountID: "acct-1", RegisteredAppSubject: receiver.Subject}
		if got := svc.verifySessionExecutionRecipient(t.Context(), caller, row); got != (receiver.Subject == a.Subject) {
			t.Fatalf("unexpected execution ownership for %s: %t", receiver.Subject, got)
		}
	}
	selectReceiver(b)
	read, err := svc.GetSession(ctx(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{WorkSessionRef: split.TargetWorkSessionRef})
	if err != nil || !proto.Equal(read.GetWorkSessionRecord().GetHandoffReceiver(), a.Projection) {
		t.Fatalf("reopened receiver: %v %v", read, err)
	}
	retry, err := svc.SplitOrRedirectInput(ctx(localappop.OperationAgentSessionSplitRedirect), req)
	if err != nil || !proto.Equal(retry.GetWorkSessionRecord().GetHandoffReceiver(), a.Projection) {
		t.Fatalf("replayed receipt: %v %v", retry, err)
	}
}
