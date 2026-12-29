package agentsession

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func newPersonalWorkService(t *testing.T) *Service {
	t.Helper()
	svc := newStage2Service(t, Options{
		PCWorkOwner: func(context.Context) (string, bool) { return "acct-1", true },
		PCWorkReceivers: func(context.Context, string, string) ([]InstalledPCWorkReceiver, error) {
			var installed []InstalledPCWorkReceiver
			for _, id := range []string{"one", "two"} {
				installed = append(installed, InstalledPCWorkReceiver{
					Subject: "worker-" + id, Projection: &runtimev1.PcWorkHandoffReceiver{
						AppId: "example.worker", DisplayName: "Worker", LaunchSelector: []byte(id), ActivitySourceRef: "src_" + id,
					},
				})
			}
			return installed, nil
		},
		AgentHandleResolver: func(ctx context.Context, d accountservice.LocalAppCallerDecision, h string, current bool) (string, error) {
			if !current {
				return h, nil
			}
			if h == "other-"+d.RegisteredAppSubject {
				return "second-private", nil
			}
			return inboxHandle(ctx, d, h, current)
		},
		MintAgentBinding: func(d accountservice.LocalAppCallerDecision, ref string) string {
			return "public-for-" + d.RegisteredAppSubject
		},
	})
	selectWorkReceiver(t, svc, "one")
	return svc
}

func selectWorkReceiver(t *testing.T, svc *Service, id string) {
	t.Helper()
	if _, err := svc.SetPcWorkHandoffReceiver(t.Context(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte(id)}); err != nil {
		t.Fatal(err)
	}
}

func personalWorkInput(subject, id, text string) *runtimev1.RouteAndSubmitInputRequest {
	return &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle: "handle-" + subject, PersonalOnly: proto.Bool(true), RequestId: id, Text: text, EntrySurface: "pc_work_new_session",
		ConfirmedHandoffReceiverRef: proto.String("src_one"),
	}
}

func submitPersonalWork(t *testing.T, svc *Service, req *runtimev1.RouteAndSubmitInputRequest) *runtimev1.RouteAndSubmitInputResponse {
	t.Helper()
	ctx := personalWeb(localappop.OperationAgentSessionRouteSubmit)
	if req.AgentHandle == "handle-desktop" {
		ctx = personalDesktop(localappop.OperationAgentSessionRouteSubmit)
	}
	got, err := svc.RouteAndSubmitInput(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func workDetail(t *testing.T, svc *Service, ref string) *runtimev1.GetSessionResponse {
	t.Helper()
	result, err := svc.GetSession(personalWeb(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
		PersonalOnly: proto.Bool(true), WorkSessionRef: ref,
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestPersonalWorkAdmissionAndReadOnlyRecovery(t *testing.T) {
	svc := newPersonalWorkService(t)
	web := personalWeb(localappop.OperationAgentSessionRouteSubmit)
	lookup := func(ctx context.Context, id string) *runtimev1.RouteAndSubmitInputResponse {
		t.Helper()
		resp, err := svc.LookupSessionSubmission(ctx, &runtimev1.LookupSessionSubmissionRequest{RequestId: id})
		if err != nil {
			t.Fatal(err)
		}
		return resp.Submission
	}
	read := personalWeb(localappop.OperationAgentSessionSubmissionLookup)
	for _, mutate := range []func(*runtimev1.RouteAndSubmitInputRequest){
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.WorkspaceRoot = "/private" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.WorkspaceWritable = true },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.AttachmentPaths = []string{"secret.txt"} },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.TrustTierHint = "trusted" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.EntrySurface = "channel:inbox" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.EntrySurface = "app.nimi.web.tool" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.SelectedCandidateRef = "guess" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.HandoffBriefText = "private" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.DelegationObjectId = "delegate" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.ReplyToMessageRef = "reply" },
		func(r *runtimev1.RouteAndSubmitInputRequest) { r.ExplicitWorkSessionRef = " __general_inbox__ " },
	} {
		req := personalWorkInput("web", "first", "prepare trip")
		mutate(req)
		if _, err := svc.RouteAndSubmitInput(web, req); status.Code(err) != codes.InvalidArgument {
			t.Fatalf("invalid envelope %v: %v", req, err)
		}
	}
	req := personalWorkInput("web", "first", "prepare trip")
	for _, confirmed := range []string{"", "src_two"} {
		req.ConfirmedHandoffReceiverRef = proto.String(confirmed)
		if _, err := svc.RouteAndSubmitInput(web, req); status.Code(err) != codes.FailedPrecondition {
			t.Fatalf("unconfirmed admission: %v", err)
		}
	}
	if lookup(read, "first") != nil {
		t.Fatal("invalid submission recorded")
	}
	req.ConfirmedHandoffReceiverRef = proto.String("src_one")
	first := submitPersonalWork(t, svc, req)
	if first.Outcome != runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_DEFERRED_BODY_OFFLINE ||
		first.OutboxId == "" || first.HandoffReceiver.GetActivitySourceRef() != "src_one" || first.WorkSessionRecord.GetAgentBinding() != "public-for-web" ||
		first.WorkSessionRecord.ReceiverOnline == nil || first.WorkSessionRecord.GetReceiverOnline() || len(first.HandoffReceiver.GetLaunchSelector()) != 0 {
		t.Fatalf("unexpected offline admission: %v", first)
	}
	selectWorkReceiver(t, svc, "two")
	duplicate := submitPersonalWork(t, svc, req)
	if !duplicate.Deduplicated || duplicate.OutboxId != first.OutboxId || !proto.Equal(duplicate, lookup(read, "first")) {
		t.Fatalf("lost receipt after receiver changed: %v %v", first, duplicate)
	}
	if lookup(personalDesktop(localappop.OperationAgentSessionSubmissionLookup), "first") != nil {
		t.Fatal("other publisher read receipt")
	}
	req.Text = "changed"
	if _, err := svc.RouteAndSubmitInput(web, req); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("same-key conflict: %v", err)
	}
	req.RequestId = "second"
	req.EntrySurface = "pc_work"
	req.ExplicitWorkSessionRef = first.ResolvedWorkSessionRef
	req.ConfirmedHandoffReceiverRef = proto.String("src_two")
	if _, err := svc.RouteAndSubmitInput(web, req); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("new preference moved an existing task: %v", err)
	}
	req.ConfirmedHandoffReceiverRef = proto.String("src_one")
	req.AgentHandle = "other-web"
	if _, err := svc.RouteAndSubmitInput(web, req); status.Code(err) != codes.NotFound {
		t.Fatalf("other partner: %v", err)
	}
	req.AgentHandle = "handle-web"
	second := submitPersonalWork(t, svc, req)
	if second.OutboxId == first.OutboxId || second.ResolvedWorkSessionRef != first.ResolvedWorkSessionRef || second.HandoffReceiver.GetActivitySourceRef() != "src_one" {
		t.Fatalf("continued wrong session or receiver: %v", second)
	}
	got := workDetail(t, svc, first.ResolvedWorkSessionRef)
	if len(got.Instructions) != 2 || got.Instructions[0].Text != "prepare trip" || got.Instructions[1].Text != "changed" || got.Instructions[0].Status != "queued" {
		t.Fatalf("unexpected instructions: %v", got)
	}
	split := &runtimev1.SplitOrRedirectInputRequest{
		RequestId: "split", AgentHandle: "handle-web", PersonalOnly: proto.Bool(true), SourceWorkSessionRef: first.ResolvedWorkSessionRef,
		SourceOutboxId: &first.OutboxId, ConfirmedHandoffReceiverRef: proto.String("src_two"),
	}
	splitCtx := personalWeb(localappop.OperationAgentSessionSplitRedirect)
	fork, err := svc.SplitOrRedirectInput(splitCtx, split)
	if err != nil || fork.WorkSessionRecord.GetHandoffReceiver().GetActivitySourceRef() != "src_two" || fork.TargetWorkSessionRef == first.ResolvedWorkSessionRef ||
		fork.WorkSessionRecord.GetAgentBinding() != "public-for-web" || lookup(read, "split").OutboxId != fork.OutboxId {
		t.Fatalf("split: %v, %v", fork, err)
	}
	if moved := workDetail(t, svc, fork.TargetWorkSessionRef); len(moved.Instructions) != 1 || moved.Instructions[0].Text != "prepare trip" {
		t.Fatalf("split wrong instruction: %v", moved)
	}
	replay, err := svc.SplitOrRedirectInput(splitCtx, split)
	if err != nil || !proto.Equal(replay, fork) {
		t.Fatalf("split replay: %v %v", replay, err)
	}
	split.SourceOutboxId = &second.OutboxId
	if _, err := svc.SplitOrRedirectInput(splitCtx, split); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("conflicting split: %v", err)
	}
	split.RequestId = "split-other"
	split.SourceOutboxId = &fork.OutboxId
	if _, err := svc.SplitOrRedirectInput(splitCtx, split); status.Code(err) != codes.NotFound {
		t.Fatalf("cross-task split: %v", err)
	}
}

func TestPersonalWorkCandidatesAndExplicitPromotion(t *testing.T) {
	svc := newPersonalWorkService(t)
	original := submitPersonalWork(t, svc, personalWorkInput("desktop", "task", "Trip holiday planning"))
	third := testCallerCtx("third", "private", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
	var hidden string
	for i := 0; i < 8; i++ {
		r, err := svc.RouteAndSubmitInput(third, &runtimev1.RouteAndSubmitInputRequest{
			RequestId: fmt.Sprintf("hidden-%d", i), AgentHandle: "local-private", EntrySurface: "pc_work_new_session", Text: "Trip holiday planning",
		})
		if err != nil {
			t.Fatal(err)
		}
		hidden = r.ResolvedWorkSessionRef
	}
	probe := personalWorkInput("web", "probe", "Trip holiday planning")
	probe.EntrySurface = "pc_work"
	response := submitPersonalWork(t, svc, probe)
	if response.Outcome != runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_AMBIGUOUS_CANDIDATES || len(response.Candidates) != 1 ||
		response.Candidates[0].WorkSessionRef != original.ResolvedWorkSessionRef || response.Candidates[0].OwnerBodyKind != "" {
		t.Fatalf("hidden work changed candidates: %v", response)
	}
	if receipt, err := svc.store.LookupSubmission(t.Context(), "acct-1", "web", "probe", ""); err != nil || receipt != nil {
		t.Fatalf("candidate recorded: %v %v", receipt, err)
	}
	probe.ExplicitWorkSessionRef = hidden
	web := personalWeb(localappop.OperationAgentSessionRouteSubmit)
	if _, err := svc.RouteAndSubmitInput(web, probe); status.Code(err) != codes.NotFound {
		t.Fatalf("private work continued: %v", err)
	}
	probe.ExplicitWorkSessionRef = original.ResolvedWorkSessionRef
	if _, err := svc.UpdateSession(personalDesktop(localappop.OperationAgentSessionUpdate), &runtimev1.UpdateSessionRequest{
		WorkSessionRef: original.ResolvedWorkSessionRef, Archived: proto.Bool(true),
	}); err != nil {
		t.Fatal(err)
	}
	archived, err := svc.ListSessions(personalWeb(localappop.OperationAgentSessionList), &runtimev1.ListSessionsRequest{
		PersonalOnly: proto.Bool(true), SearchQuery: "trip planning", IncludeArchived: true, SessionKinds: []string{"pc_work"},
	})
	if err != nil || len(archived.Items) != 1 || archived.Items[0].ArchivedAt == "" {
		t.Fatalf("archived task not searchable: %v %v", archived, err)
	}
	submitPersonalWork(t, svc, probe)
	if len(workDetail(t, svc, original.ResolvedWorkSessionRef).Instructions) != 2 {
		t.Fatal("candidate probe ran as an instruction")
	}
	search, err := svc.ListSessions(personalWeb(localappop.OperationAgentSessionList), &runtimev1.ListSessionsRequest{PersonalOnly: proto.Bool(true), SearchQuery: "PLANNING  trip"})
	if err != nil || search.TotalVisibleCount != 1 || search.Items[0].WorkSessionRef != original.ResolvedWorkSessionRef {
		t.Fatalf("multiword search: %v %v", search, err)
	}
	var first *runtimev1.RouteAndSubmitInputResponse
	var turns []string
	for i := 0; i < 7; i++ {
		q := inboxQuestion("web", fmt.Sprint(i))
		q.Text = fmt.Sprintf("Trip ideas #%d", i)
		first = submitPersonalWork(t, svc, q)
		turns = append(turns, first.GetTurnRef())
		if i == 2 {
			// Many events in one inbox, not many questions (which rotate the inbox).
			for range 128 {
				if _, err := svc.store.AppendBrainEvent(web, "acct-1", first.ResolvedWorkSessionRef, "text_delta", "{}", time.Now()); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	if first.WorkSessionRecord.HeadSeq <= 128 {
		t.Fatalf("expected selected turns beyond the first page, got %d", first.WorkSessionRecord.HeadSeq)
	}
	second := inboxQuestion("web", "next")
	second.Text = "newer question"
	submitPersonalWork(t, svc, second)
	promote := personalWorkInput("web", "promote", "Make a plan")
	promote.CardSourceSessionRef = first.ResolvedWorkSessionRef
	promote.CardSourceMaxSeq = first.WorkSessionRecord.HeadSeq
	promote.CardSourceTurnRefs = []string{"unavailable"}
	if _, err := svc.RouteAndSubmitInput(web, promote); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("missing selected turn accepted: %v", err)
	}
	promote.CardSourceTurnRefs = append(turns[:2:2], turns[3:]...)
	promoted := submitPersonalWork(t, svc, promote)
	if promoted.PromotedHandoffTurns != 6 || promoted.HandoffReceiver.GetActivitySourceRef() != "src_one" {
		t.Fatalf("promotion: %v", promoted)
	}
	var payload string
	if err := svc.store.readDB.QueryRow("SELECT payload_json FROM runtime_body_outbox WHERE outbox_id=?", promoted.OutboxId).Scan(&payload); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(payload, "Trip ideas #6") || !strings.Contains(payload, "Trip ideas #0") ||
		strings.Contains(payload, "Trip ideas #2") || strings.Contains(payload, "newer question") {
		t.Fatalf("handoff differed from selection: %s", payload)
	}
}

func TestHomeDefaultAppliesOnlyToNewWorkWithoutAPreference(t *testing.T) {
	svc := newPersonalWorkService(t)
	installed := svc.pcWorkReceivers
	withHome := func(ctx context.Context, accountID, subject string) ([]InstalledPCWorkReceiver, error) {
		items, err := installed(ctx, accountID, subject)
		for i := range items {
			items[i].Projection.IncludedWithHome = items[i].Subject == "worker-two"
		}
		return items, err
	}
	svc.pcWorkReceivers = withHome
	original := submitPersonalWork(t, svc, personalWorkInput("web", "original", "Original task"))
	clear := func() {
		t.Helper()
		response, err := svc.SetPcWorkHandoffReceiver(t.Context(), &runtimev1.SetPcWorkHandoffReceiverRequest{})
		if err != nil || response.GetSelected().GetActivitySourceRef() != "src_two" {
			t.Fatalf("clear to Home: %v %v", response, err)
		}
	}
	clear()
	continuation := personalWorkInput("web", "continue", "Continue here")
	continuation.EntrySurface = "pc_work"
	continuation.ExplicitWorkSessionRef = original.ResolvedWorkSessionRef
	if got := submitPersonalWork(t, svc, continuation); got.HandoffReceiver.GetActivitySourceRef() != "src_one" {
		t.Fatalf("existing task moved: %v", got)
	}
	newTask := personalWorkInput("web", "new", "New task")
	newTask.ConfirmedHandoffReceiverRef = proto.String("src_two")
	if got := submitPersonalWork(t, svc, newTask); got.HandoffReceiver.GetActivitySourceRef() != "src_two" {
		t.Fatalf("new task did not use Home: %v", got)
	}
	// Change the selection after initial resolution, before the writer starts.
	for _, change := range []string{"preference", "binding"} {
		t.Run(change, func(t *testing.T) {
			svc.pcWorkReceivers = withHome
			clear()
			svc.pcWorkReceivers = func(ctx context.Context, accountID, subject string) ([]InstalledPCWorkReceiver, error) {
				items, err := withHome(ctx, accountID, subject)
				if change == "preference" {
					svc.pcWorkReceivers = withHome
					selectWorkReceiver(t, svc, "one")
				} else {
					// The same registered subject is no longer Home's default.
					svc.pcWorkReceivers = installed
				}
				return items, err
			}
			newTask.RequestId = change
			if _, err := svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), newTask); status.Code(err) != codes.FailedPrecondition {
				t.Fatalf("committed stale default: %v", err)
			}
			if receipt, err := svc.store.LookupSubmission(t.Context(), "acct-1", "web", change, ""); err != nil || receipt != nil {
				t.Fatalf("unexpected submission: %v %v", receipt, err)
			}
		})
	}
}

func TestPersonalWorkRechecksRegistrationAtCommit(t *testing.T) {
	svc := newPersonalWorkService(t)
	receivers := svc.pcWorkReceivers
	svc.pcWorkReceivers = func(ctx context.Context, accountID, subject string) ([]InstalledPCWorkReceiver, error) {
		// The selected subject is still in sessions.db but the registration
		// is withdrawn after the initial resolution.
		svc.pcWorkReceivers = func(context.Context, string, string) ([]InstalledPCWorkReceiver, error) { return nil, nil }
		return receivers(ctx, accountID, subject)
	}
	req := personalWorkInput("web", "registration", "Start a task")
	if _, err := svc.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), req); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("accepted an unavailable receiver: %v", err)
	}
	if receipt, err := svc.store.LookupSubmission(t.Context(), "acct-1", "web", req.RequestId, ""); err != nil || receipt != nil {
		t.Fatalf("committed after registration disappeared: %v %v", receipt, err)
	}
}

func workCarrier(op localappop.Operation) context.Context {
	return testCallerCtx("example.worker", "worker-one", DomainAgentBodyPC, op)
}

func registerWorkCarrier(t *testing.T, svc *Service) *runtimev1.RegisterBodyCarrierResponse {
	t.Helper()
	lease, err := svc.RegisterBodyCarrier(workCarrier(localappop.OperationAgentBodyPCRegister), &runtimev1.RegisterBodyCarrierRequest{
		DeviceId: "pc", InstanceId: "worker", CapabilityNamespace: DefaultPCNamespace,
	})
	if err != nil {
		t.Fatal(err)
	}
	return lease
}

func TestBoundPCReceiverContinuesPersonalTaskWithoutChangingPreference(t *testing.T) {
	svc := newPersonalWorkService(t)
	registerWorkCarrier(t, svc)
	first := submitPersonalWork(t, svc, personalWorkInput("web", "remote", "make a plan"))
	selectWorkReceiver(t, svc, "two")
	input := &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle: "local-private", Text: "continue on this PC", EntrySurface: "pc_work",
		ExplicitWorkSessionRef: first.ResolvedWorkSessionRef, RequestId: "pc", TrustTierHint: "trusted",
	}
	receiver := func(subject string) context.Context {
		return testCallerCtxWithDomains("example.worker", subject, DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit,
			DomainAgentLocal, DomainAgentSessionManage, DomainAgentBodyPC)
	}
	if _, err := svc.RouteAndSubmitInput(receiver("worker-two"), input); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("new receiver wrote old work: %v", err)
	}
	got, err := svc.RouteAndSubmitInput(receiver("worker-one"), input)
	if err != nil || got.ResolvedWorkSessionRef != first.ResolvedWorkSessionRef || got.OutboxId == "" {
		t.Fatalf("original receiver could not continue: %v %v", got, err)
	}
	if detail := workDetail(t, svc, first.ResolvedWorkSessionRef); len(detail.Instructions) != 2 || detail.Instructions[1].Text != input.Text {
		t.Fatalf("missing cross-terminal continuation: %v", detail)
	}
	svc.pcWorkReceivers = nil
	if _, err := svc.RouteAndSubmitInput(receiver("worker-one"), input); status.Code(err) != codes.NotFound {
		t.Fatalf("unavailable receiver recovered task by replay: %v", err)
	}
}

func TestUnavailableMemoryBlocksStepWithoutInvalidatingReceiver(t *testing.T) {
	svc := newPersonalWorkService(t)
	lease := registerWorkCarrier(t, svc)
	work := submitPersonalWork(t, svc, personalWorkInput("web", "blocked", "test"))
	svc.SetReadSetQualifier(func(context.Context, string, string, string, int64) (bool, int64, error) {
		return false, 0, fmt.Errorf("memory unavailable")
	})
	svc.SetBodyStepExecutor(func(context.Context, BodyStepExecutionInput, BodyStepEmitter) (BodyStepExecutionResult, error) {
		t.Error("executed without memory qualification")
		return BodyStepExecutionResult{}, nil
	})
	err := svc.StreamLocalAgentBodyStep(&runtimev1.StreamLocalAgentBodyStepRequest{
		StepRequestId: "step", WorkSessionRef: work.ResolvedWorkSessionRef,
		DeviceId: "pc", CapabilityNamespace: DefaultPCNamespace, LeaseEpoch: lease.LeaseEpoch,
		Purpose:         runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_INFERENCE,
		WorkingMessages: []*runtimev1.BodyWorkingMessage{{Role: "user", ContentJson: `"test"`, OutboxId: work.OutboxId}},
	}, &fakeBodyStepStream{ctx: workCarrier(localappop.OperationAgentBodyPCStepStream)})
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE {
		t.Fatalf("expected a local AI failure, got %v", err)
	}
	_, err = svc.ReportBodySessionProjection(workCarrier(localappop.OperationAgentBodyPCProjectionReport),
		&runtimev1.ReportBodySessionProjectionRequest{
			DeviceId: "pc", CapabilityNamespace: DefaultPCNamespace, LeaseEpoch: lease.LeaseEpoch,
			WorkSessionRef: work.ResolvedWorkSessionRef, ProjectionSeq: 1, OutboxId: &work.OutboxId, InstructionStatus: proto.String("failed"),
		})
	if err != nil || workDetail(t, svc, work.ResolvedWorkSessionRef).Instructions[0].Status != "failed" {
		t.Fatalf("failed result unavailable: %v", err)
	}
}

func TestPersonalWorkTurnPermissionsAndInstructionReports(t *testing.T) {
	svc := newPersonalWorkService(t)
	req := personalWorkInput("desktop", "first", "start")
	req.WorkspaceRoot = "/private/path"
	req.WorkspaceWritable = true
	first := submitPersonalWork(t, svc, req)
	ref := first.ResolvedWorkSessionRef
	checkTurn := func(input *runtimev1.RouteAndSubmitInputRequest, receipt *runtimev1.RouteAndSubmitInputResponse, saved, effective string, remote bool) {
		t.Helper()
		if receipt.EffectivePermissionMode != effective || receipt.WorkSessionRecord.WorkspaceRoot != "" {
			t.Fatalf("public permission: %v", receipt)
		}
		var raw string
		if err := svc.store.readDB.QueryRow("SELECT payload_json FROM runtime_body_outbox WHERE outbox_id=?", receipt.OutboxId).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var payload struct {
			RemoteTurn, WorkspaceWritable bool
			PermissionMode                string
		}
		if err := json.Unmarshal([]byte(raw), &payload); err != nil || payload.RemoteTurn != remote || payload.WorkspaceWritable != input.WorkspaceWritable || payload.PermissionMode != effective {
			t.Fatalf("effective turn: %s %v", raw, err)
		}
		stored, err := svc.store.GetSession(t.Context(), "acct-1", ref)
		if err != nil || stored.Record.PermissionMode != saved {
			t.Fatalf("persistent mode: %v %v", stored, err)
		}
	}
	checkTurn(req, first, "workspace-edit", "workspace-edit", false)
	setMode := func(mode string) {
		t.Helper()
		if _, err := svc.UpdateSession(personalDesktop(localappop.OperationAgentSessionUpdate), &runtimev1.UpdateSessionRequest{
			WorkSessionRef: ref, PermissionMode: &mode,
		}); err != nil {
			t.Fatal(err)
		}
	}
	var last *runtimev1.RouteAndSubmitInputResponse
	for _, mode := range []string{"readonly", "plan-readonly", "strict", "workspace-edit"} {
		setMode(mode)
		continuation := personalWorkInput("web", "next-"+mode, "continue "+mode)
		continuation.EntrySurface = ""
		continuation.ExplicitWorkSessionRef = ref
		last = submitPersonalWork(t, svc, continuation)
		want := mode
		if mode == "workspace-edit" {
			want = "strict"
		}
		checkTurn(continuation, last, mode, want, true)
	}
	other := submitPersonalWork(t, svc, personalWorkInput("web", "other", "separate"))
	lease := registerWorkCarrier(t, svc)
	if len(lease.PendingIntents) != 6 {
		t.Fatalf("offline queue: %v", lease)
	}
	var seq int64
	report := func(id, state, result string) (*runtimev1.ReportBodySessionProjectionResponse, error) {
		seq++
		r := &runtimev1.ReportBodySessionProjectionRequest{DeviceId: "pc", LeaseEpoch: lease.LeaseEpoch, CapabilityNamespace: DefaultPCNamespace, WorkSessionRef: ref, ProjectionSeq: seq}
		if id != "" {
			r.OutboxId = &id
			r.InstructionStatus = &state
			r.ResultText = &result
		} else {
			r.Status = state
		}
		return svc.ReportBodySessionProjection(workCarrier(localappop.OperationAgentBodyPCProjectionReport), r)
	}
	applied := func(id, state, result string) {
		t.Helper()
		got, err := report(id, state, result)
		if err != nil || !got.GetApplied() {
			t.Fatalf("report %q: %v %v", state, got, err)
		}
	}
	ack := func(id string) {
		t.Helper()
		resp, err := svc.AckBodyOutbox(workCarrier(localappop.OperationAgentBodyPCOutboxAck), &runtimev1.AckBodyOutboxRequest{
			DeviceId: "pc", LeaseEpoch: lease.LeaseEpoch, CapabilityNamespace: DefaultPCNamespace, OutboxId: id, ResultState: "completed",
		})
		if err != nil || !resp.GetAcked() {
			t.Fatalf("ack: %v %v", resp, err)
		}
	}
	if _, err := report(other.OutboxId, "completed", "wrong"); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("incorrect outbox: %v", err)
	}
	if _, err := report(first.OutboxId, "idle", ""); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("idle reported as instruction: %v", err)
	}
	if _, err := report(first.OutboxId, "completed", strings.Repeat("字", 4097)); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("unbounded result: %v", err)
	}
	ack(first.OutboxId)
	applied("", "idle", "")
	if got := workDetail(t, svc, ref).Instructions[0]; got.Status != "received" || got.ResultText != "" {
		t.Fatalf("idle or ack completed a task: %v", got)
	}
	applied(first.OutboxId, "running", "")
	applied(first.OutboxId, "paused", "")
	if workDetail(t, svc, ref).Instructions[0].Status != "paused" {
		t.Fatal("recovered task still says running")
	}
	applied(first.OutboxId, "running", "")
	applied(first.OutboxId, "waiting_approval", "")
	// A repeated observation with a newer sequence still fences the
	// intermediate state that was delayed in transit.
	delayed := seq + 1
	seq = delayed
	applied(first.OutboxId, "waiting_approval", "")
	r, err := svc.ReportBodySessionProjection(workCarrier(localappop.OperationAgentBodyPCProjectionReport),
		&runtimev1.ReportBodySessionProjectionRequest{
			DeviceId: "pc", LeaseEpoch: lease.LeaseEpoch, CapabilityNamespace: DefaultPCNamespace, WorkSessionRef: ref,
			ProjectionSeq: delayed, OutboxId: &first.OutboxId, InstructionStatus: proto.String("running"),
		})
	if err != nil || !r.GetStaleIgnored() {
		t.Fatalf("older progress displaced the latest observation: %v %v", r, err)
	}
	applied(first.OutboxId, "received", "")
	applied(last.OutboxId, "running", "")
	if got := workDetail(t, svc, ref).Instructions; got[0].Status != "waiting_approval" || got[4].Status != "running" {
		t.Fatalf("interleaved instructions: %v", got)
	}
	applied(last.OutboxId, "completed", "result")
	applied(last.OutboxId, "completed", "result")
	ack(last.OutboxId)
	applied(first.OutboxId, "stopped", "")
	applied("", "idle", "")
	if r, err := report(last.OutboxId, "failed", "late"); err != nil || !r.GetStaleIgnored() {
		t.Fatalf("late status: %v %v", r, err)
	}
	got := workDetail(t, svc, ref)
	if len(got.Instructions) != 5 || got.Instructions[0].Status != "stopped" || got.Instructions[4].Status != "completed" || got.Instructions[4].ResultText != "result" ||
		!got.WorkSessionRecord.GetReceiverOnline() || strings.Contains(got.String(), "/private/path") {
		t.Fatalf("wrong instruction results or local details: %v", got)
	}
	stored, err := svc.store.GetSession(t.Context(), "acct-1", ref)
	if err != nil || stored.Record.PermissionMode != "workspace-edit" {
		t.Fatalf("local mode lost: %v %v", stored, err)
	}
}

func TestPersonalWorkOverviewReceiverAndAttentionOnlyChanges(t *testing.T) {
	svc := newPersonalWorkService(t)
	previous, err := svc.RegisterBodyCarrier(workCarrier(localappop.OperationAgentBodyPCRegister), &runtimev1.RegisterBodyCarrierRequest{
		DeviceId: "other", InstanceId: "worker", CapabilityNamespace: DefaultPCNamespace,
	})
	if err != nil {
		t.Fatal(err)
	}
	submitPersonalWork(t, svc, personalWorkInput("web", "previous", "pinned to other device"))
	if _, err := svc.UnregisterBodyCarrier(workCarrier(localappop.OperationAgentBodyPCUnregister), &runtimev1.UnregisterBodyCarrierRequest{
		DeviceId: "other", CapabilityNamespace: DefaultPCNamespace, LeaseEpoch: previous.LeaseEpoch,
	}); err != nil {
		t.Fatal(err)
	}
	first := submitPersonalWork(t, svc, personalWorkInput("web", "one", "first"))
	selectWorkReceiver(t, svc, "two")
	second := personalWorkInput("web", "two", "second")
	second.ConfirmedHandoffReceiverRef = proto.String("src_two")
	submitPersonalWork(t, svc, second)
	var lookups atomic.Int32
	installed := svc.pcWorkReceivers
	svc.pcWorkReceivers = func(ctx context.Context, accountID, subject string) ([]InstalledPCWorkReceiver, error) {
		lookups.Add(1)
		return installed(ctx, accountID, subject)
	}
	ctx, cancel := context.WithCancel(personalWeb(localappop.OperationAgentSessionOverviewWatch))
	defer cancel()
	stream := &multiDeltaOverviewStream{ctx: ctx, notify: make(chan struct{}, 10)}
	done := make(chan error, 1)
	go func() {
		done <- svc.WatchSessionOverview(&runtimev1.WatchSessionOverviewRequest{PersonalOnly: proto.Bool(true)}, stream)
	}()
	next := func(seq uint64) *runtimev1.SessionOverviewDelta {
		t.Helper()
		select {
		case <-stream.notify:
			result := stream.snapshot()[seq-1]
			if result.OverviewSeq != seq || result.CarrierOnline || result.ActivePcCarrierAppId != "" {
				t.Fatalf("non-personal carrier state: %v", result)
			}
			return result
		case err := <-done:
			t.Fatalf("unexpected watch end: %v", err)
		case <-time.After(3 * time.Second):
			t.Fatalf("missing overview change %d", seq)
		}
		return nil
	}
	if base := next(1); len(base.UpsertedSessions) != 3 || !base.FullBaseline {
		t.Fatalf("initial tasks: %v", base)
	}
	if n := lookups.Load(); n != 2 {
		t.Fatalf("baseline made %d registration lookups for two receivers", n)
	}
	lease := registerWorkCarrier(t, svc)
	if online := next(2); len(online.UpsertedSessions) != 1 || online.UpsertedSessions[0].WorkSessionRef != first.ResolvedWorkSessionRef || !online.UpsertedSessions[0].GetReceiverOnline() {
		t.Fatalf("receiver liveness: %v", online)
	}
	_, err = svc.ReportBodySessionProjection(workCarrier(localappop.OperationAgentBodyPCProjectionReport), &runtimev1.ReportBodySessionProjectionRequest{
		DeviceId: "pc", LeaseEpoch: lease.LeaseEpoch, CapabilityNamespace: DefaultPCNamespace, WorkSessionRef: first.ResolvedWorkSessionRef, ProjectionSeq: 1,
		PendingAttention: &runtimev1.PendingAttentionInput{AttentionId: "approve", AttentionKind: "tool_approval", SummaryJson: "private"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := next(3); len(got.AttentionItems) != 1 || got.AttentionItems[0].SummaryJson != "" || got.AttentionItems[0].TrustScope != "" {
		t.Fatalf("attention: %v", got)
	}
	if got := workDetail(t, svc, first.ResolvedWorkSessionRef); len(got.AttentionItems) != 1 || got.AttentionItems[0].AgentBinding != "" {
		t.Fatalf("attention detail: %v", got)
	}
	if _, err := svc.store.writeDB.Exec("UPDATE runtime_session_pending_attention SET expires_at='2020-01-01T00:00:00Z' WHERE attention_id='approve'"); err != nil {
		t.Fatal(err)
	}
	lookups.Store(0)
	svc.notifyOverviewChange("acct-1", nil, nil)
	if n := lookups.Load(); n != 2 {
		t.Fatalf("refresh made %d registration lookups for two receivers", n)
	}
	if expired := next(4); len(expired.AttentionItems) != 0 || len(expired.UpsertedSessions) != 0 {
		t.Fatalf("attention-only expiration: %v", expired)
	}
	if _, err := svc.UnregisterBodyCarrier(workCarrier(localappop.OperationAgentBodyPCUnregister), &runtimev1.UnregisterBodyCarrierRequest{
		DeviceId: "pc", LeaseEpoch: lease.LeaseEpoch, CapabilityNamespace: DefaultPCNamespace,
	}); err != nil {
		t.Fatal(err)
	}
	if offline := next(5); len(offline.UpsertedSessions) != 1 || offline.UpsertedSessions[0].GetReceiverOnline() {
		t.Fatalf("disconnect: %v", offline)
	}
	svc.NotifyPersonalInventoryChanged("another-account")
	svc.NotifyPersonalInventoryChanged("acct-1")
	if delta := next(6); !delta.GetInventoryChanged() || delta.FullBaseline || len(delta.UpsertedSessions) != 0 {
		t.Fatalf("inventory-only notification: %v", delta)
	}
	if len(stream.snapshot()) != 6 {
		t.Fatal("another account triggered a refresh")
	}
	cancel()
	if err := <-done; err != context.Canceled {
		t.Fatal(err)
	}
}

func TestWorkInstructionExtendsExistingOutboxInPlace(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.db")
	db, err := sql.Open("sqlite", runtimepersistence.SQLiteFileURI(path, "_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)"))
	if err != nil {
		t.Fatal(err)
	}
	// Previous v3 outbox with an ACK but no per-instruction execution report.
	_, err = db.Exec(`CREATE TABLE runtime_session_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
        INSERT INTO runtime_session_meta VALUES ('schema_version','3');
        CREATE TABLE runtime_body_outbox (
            outbox_id TEXT PRIMARY KEY,account_id TEXT,device_id TEXT,capability_namespace TEXT,
            work_session_ref TEXT,agent_binding TEXT,command_kind INTEGER,payload_json TEXT,
            payload_hash TEXT,state TEXT,result_state TEXT,created_at TEXT,acked_at TEXT,input_committed INTEGER,
            recipient_subject TEXT,recipient_app_id TEXT,recipient_required INTEGER
        );
        INSERT INTO runtime_body_outbox VALUES ('old','account','pc','os.pc.workspace','task','agent',
            1,'{"text":"before restart"}','','acked','completed','2026-01-01','2026-01-02',0,'subject','app',1)`)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	got, err := st.workInstructions(t.Context(), "account", "task", "")
	if err != nil || len(got) != 1 || got[0].Status != "received" || got[0].Text != "before restart" || got[0].UpdatedAt != "2026-01-02" {
		t.Fatalf("pre-existing delivery: %v %v", got, err)
	}
}

func TestNativeWorkCandidatesApplyPublisherFilterBeforeLimit(t *testing.T) {
	svc := newStage2Service(t, Options{})
	submit := func(subject, id string) *runtimev1.RouteAndSubmitInputResponse {
		t.Helper()
		r, err := svc.RouteAndSubmitInput(testCallerCtx(subject, subject, DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit),
			&runtimev1.RouteAndSubmitInputRequest{
				AgentHandle: "agent", RequestId: id, Text: "Active task", EntrySurface: "pc_work_new_session",
			})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	own := submit("owner", "own")
	for i := 0; i < 9; i++ {
		submit("other", fmt.Sprint(i))
	}
	result, err := svc.RouteAndSubmitInput(testCallerCtx("owner", "owner", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit),
		&runtimev1.RouteAndSubmitInputRequest{AgentHandle: "agent", RequestId: "probe", Text: "Active task"})
	if err != nil || result.GetResolvedWorkSessionRef() != own.GetResolvedWorkSessionRef() {
		t.Fatalf("private publisher displaced the only visible task: %v %v", result, err)
	}
}
