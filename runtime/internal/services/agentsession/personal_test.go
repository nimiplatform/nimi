package agentsession

import (
	"context"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func personalDesktop(op localappop.Operation) context.Context {
	return testCallerCtxWithDomains("nimi.desktop", "desktop", DomainAgentLocal, op,
		DomainAgentLocal, DomainAgentSessionManage, DomainAgentBodyApp, string(localappop.DomainAgentPersonal))
}

func personalWeb(op localappop.Operation) context.Context {
	return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "acct-1", AppID: "nimi.web", RegisteredAppSubject: "web",
		TrustClass: accountservice.LocalAppTrustClassRemote, AuthorityClass: localappop.AuthorityClassAppAccess,
		Operation: op, OperationCapability: DomainAgentLocal, ActivatedDomains: "agent.local,agent.personal",
		ExpiresAt: time.Now().Add(time.Hour),
	})
}

func TestPersonalSessionWatch(t *testing.T) {
	svc := personalServiceWithReceiver(t)
	pc := func(op localappop.Operation) context.Context {
		return testCallerCtx("example.worker", "receiver-subject", DomainAgentBodyPC, op)
	}
	lease, err := svc.RegisterBodyCarrier(pc(localappop.OperationAgentBodyPCRegister), &runtimev1.RegisterBodyCarrierRequest{
		DeviceId: "device", InstanceId: "worker-1", CapabilityNamespace: DefaultPCNamespace,
	})
	if err != nil {
		t.Fatal(err)
	}
	task, err := svc.RouteAndSubmitInput(personalDesktop(localappop.OperationAgentSessionRouteSubmit), &runtimev1.RouteAndSubmitInputRequest{
		RequestId: "work", AgentHandle: "agent", ConfirmedHandoffReceiverRef: proto.String("src_one"), EntrySurface: "pc_work_new_session", Text: "Plan", WorkspaceRoot: "/local/hidden",
	})
	if err != nil {
		t.Fatal(err)
	}
	ref := task.ResolvedWorkSessionRef
	project := func(seq int64, status string) {
		t.Helper()
		report, err := svc.ReportBodySessionProjection(pc(localappop.OperationAgentBodyPCProjectionReport), &runtimev1.ReportBodySessionProjectionRequest{
			WorkSessionRef: ref, DeviceId: "device", LeaseEpoch: lease.LeaseEpoch, CapabilityNamespace: DefaultPCNamespace, ProjectionSeq: seq,
			Status: status, LatestReceiptJson: `{"private":"receipt"}`,
			PendingAttention: &runtimev1.PendingAttentionInput{AttentionId: "approval", AttentionKind: "approval_needed", SummaryJson: `{"private":"attention"}`},
		})
		if err != nil || !report.GetApplied() {
			t.Fatalf("body report: %v %v", report, err)
		}
	}
	project(1, "running")
	watch := func(ctx context.Context, personal bool) *multiDeltaOverviewStream {
		t.Helper()
		ctx, cancel := context.WithCancel(ctx)
		stream := &multiDeltaOverviewStream{ctx: ctx, notify: make(chan struct{}, 8)}
		done := make(chan error, 1)
		go func() {
			done <- svc.WatchSessionOverview(&runtimev1.WatchSessionOverviewRequest{PersonalOnly: proto.Bool(personal)}, stream)
		}()
		t.Cleanup(func() {
			cancel()
			if err := <-done; err != context.Canceled {
				t.Errorf("watch stopped: %v", err)
			}
		})
		return stream
	}
	next := func(stream *multiDeltaOverviewStream, seq uint64) *runtimev1.SessionOverviewDelta {
		t.Helper()
		select {
		case <-stream.notify:
			return stream.snapshot()[seq-1]
		case <-time.After(3 * time.Second):
			t.Fatalf("missing overview update %d", seq)
			return nil
		}
	}
	management := watch(personalDesktop(localappop.OperationAgentSessionOverviewWatch), false)
	if baseline := next(management, 1); !baseline.CarrierOnline || len(baseline.AttentionItems) != 1 {
		t.Fatalf("missing management data: %v", baseline)
	}
	remote := watch(personalWeb(localappop.OperationAgentSessionOverviewWatch), true)
	check := func(seq uint64, status string) {
		t.Helper()
		delta := next(remote, seq)
		if len(delta.UpsertedSessions) != 1 || delta.UpsertedSessions[0].UpdatedAt == "" {
			t.Fatalf("unexpected overview: %v", delta)
		}
		want := &runtimev1.SessionOverviewDelta{
			OverviewSeq: seq, FullBaseline: seq == 1, UpsertedSessions: []*runtimev1.WorkSessionRecord{{
				WorkSessionRef: ref, SessionKind: "pc_work", Title: "Plan", Status: status,
				HandoffReceiver: &runtimev1.PcWorkHandoffReceiver{AppId: "example.worker", DisplayName: "Worker", ActivitySourceRef: "src_one"}, ReceiverOnline: proto.Bool(true),
				CreatedAt: task.WorkSessionRecord.CreatedAt, UpdatedAt: delta.UpsertedSessions[0].UpdatedAt,
			}},
		}
		if len(delta.AttentionItems) != 1 || delta.AttentionItems[0].UpdatedAt == "" {
			t.Fatalf("missing personal approval: %v", delta)
		}
		want.AttentionItems = []*runtimev1.PendingAttentionRecord{{AttentionId: "approval", WorkSessionRef: ref, AttentionKind: "approval_needed", UpdatedAt: delta.AttentionItems[0].UpdatedAt}}
		if !proto.Equal(delta, want) {
			t.Fatalf("personal overview: %v", delta)
		}
	}
	check(1, "running")
	svc.notifyOverviewChange("acct-1", nil, nil)
	if _, err := svc.RouteAndSubmitInput(testCallerCtx("app", "third", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit),
		&runtimev1.RouteAndSubmitInputRequest{AgentHandle: "agent", RequestId: "third", Text: "Private task", EntrySurface: "pc_work_new_session"}); err != nil {
		t.Fatal(err)
	}
	project(2, "waiting_approval")
	check(2, "waiting_approval")
	if _, err := svc.UpdateSession(personalDesktop(localappop.OperationAgentSessionUpdate), &runtimev1.UpdateSessionRequest{
		WorkSessionRef: ref, Archived: proto.Bool(true),
	}); err != nil {
		t.Fatal(err)
	}
	if delta := next(remote, 3); !proto.Equal(delta, &runtimev1.SessionOverviewDelta{OverviewSeq: 3, RemovedWorkSessionRefs: []string{ref}}) {
		t.Fatalf("archived: %v", delta)
	}
	if _, err := svc.DeleteSession(personalDesktop(localappop.OperationAgentSessionDelete), &runtimev1.DeleteSessionRequest{WorkSessionRef: ref, Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	inbox, err := svc.RouteAndSubmitInput(personalDesktop(localappop.OperationAgentSessionRouteSubmit),
		&runtimev1.RouteAndSubmitInputRequest{RequestId: "question", AgentHandle: "agent", Text: "Question", ExplicitWorkSessionRef: "__general_inbox__"})
	if err != nil {
		t.Fatal(err)
	}
	if delta := next(remote, 4); len(delta.UpsertedSessions) != 1 || delta.UpsertedSessions[0].WorkSessionRef != inbox.ResolvedWorkSessionRef || len(delta.RemovedWorkSessionRefs) != 0 {
		t.Fatalf("unexpected removal or missing inbox: %v", delta)
	}
}

func TestPersonalSessionReadAdmission(t *testing.T) {
	svc := newStage2Service(t, Options{})
	for _, tc := range []struct {
		name     string
		remote   bool
		domains  string
		personal *bool
	}{
		{"remote omitted view", true, "agent.local,agent.personal", nil},
		{"remote requested native view", true, "agent.local,agent.personal,agent.session.manage", proto.Bool(false)},
		{"remote missing personal", true, "agent.local", proto.Bool(true)},
		{"remote missing local", true, "agent.personal", proto.Bool(true)},
		{"manager without personal", false, "agent.local,agent.session.manage", proto.Bool(true)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			caller := func(op localappop.Operation) context.Context {
				d, _ := accountservice.AuthorizedLocalAppDecisionFromContext(personalDesktop(op))
				if tc.remote {
					d.TrustClass = accountservice.LocalAppTrustClassRemote
				}
				d.ActivatedDomains = tc.domains
				return accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), d)
			}
			if _, err := svc.GetSession(caller(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
				WorkSessionRef: "unknown", PersonalOnly: tc.personal,
			}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("get: %v", err)
			}
			q := inboxQuestion("web", "first")
			q.PersonalOnly = tc.personal
			if _, err := svc.RouteAndSubmitInput(caller(localappop.OperationAgentSessionRouteSubmit), q); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("submit: %v", err)
			}
			if _, err := svc.StopBrainSessionTurn(caller(localappop.OperationAgentSessionBrainTurnStop), &runtimev1.StopBrainSessionTurnRequest{
				WorkSessionRef: "unknown", ExpectedTurnRef: "turn", PersonalOnly: tc.personal,
			}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("stop: %v", err)
			}
			if err := svc.SubscribeBrainSessionEvents(&runtimev1.SubscribeBrainSessionEventsRequest{
				WorkSessionRef: "unknown", PersonalOnly: tc.personal,
			}, &fakeBrainEventStream{ctx: caller(localappop.OperationAgentSessionBrainEventsSubscribe)}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("events: %v", err)
			}
			if _, err := svc.ListSessions(caller(localappop.OperationAgentSessionList), &runtimev1.ListSessionsRequest{
				PersonalOnly: tc.personal,
			}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("list: %v", err)
			}
			ctx, cancel := context.WithTimeout(caller(localappop.OperationAgentSessionOverviewWatch), time.Second)
			defer cancel()
			if err := svc.WatchSessionOverview(&runtimev1.WatchSessionOverviewRequest{PersonalOnly: tc.personal},
				&multiDeltaOverviewStream{ctx: ctx}); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("watch: %v", err)
			}
		})
	}
}

func personalServiceWithReceiver(t *testing.T) *Service {
	t.Helper()
	svc := newStage2Service(t, Options{
		PCWorkOwner: func(context.Context) (string, bool) { return "acct-1", true },
		PCWorkReceivers: func(context.Context, string, string) ([]InstalledPCWorkReceiver, error) {
			return []InstalledPCWorkReceiver{{Subject: "receiver-subject", Projection: &runtimev1.PcWorkHandoffReceiver{
				AppId: "example.worker", DisplayName: "Worker", ActivitySourceRef: "src_one", LaunchSelector: []byte("selector"),
			}}}, nil
		},
	})
	if _, err := svc.SetPcWorkHandoffReceiver(t.Context(), &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte("selector")}); err != nil {
		t.Fatal(err)
	}
	return svc
}

func TestPersonalSessionHandoffReceiver(t *testing.T) {
	svc := personalServiceWithReceiver(t)
	op := localappop.OperationAgentSessionHandoffReceiverGet
	web := personalWeb(op)
	decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(web)
	for _, domains := range []string{"agent.local,agent.session.manage", "agent.personal"} {
		decision.ActivatedDomains = domains
		ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), decision)
		if _, err := svc.GetSelectedPcWorkHandoffReceiver(ctx, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{}); status.Code(err) != codes.PermissionDenied {
			t.Fatalf("remote receiver with %s: %v", domains, err)
		}
	}
	want := &runtimev1.PcWorkHandoffReceiver{AppId: "example.worker", DisplayName: "Worker", ActivitySourceRef: "src_one"}
	for _, ctx := range []context.Context{web, testCallerCtx("app", "sender", DomainAgentLocal, op)} {
		res, err := svc.GetSelectedPcWorkHandoffReceiver(ctx, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{})
		if err != nil || !proto.Equal(res.GetSelected(), want) || res.GetSenderScopeRef() == "" {
			t.Fatalf("sender receiver preview: %v %v", res, err)
		}
	}
}

func TestPersonalSessionOwnershipAndSearch(t *testing.T) {
	svc := personalServiceWithReceiver(t)
	submit := func(ctx context.Context, req *runtimev1.RouteAndSubmitInputRequest) *runtimev1.WorkSessionRecord {
		t.Helper()
		req.AgentHandle = "agent-private-binding"
		resp, err := svc.RouteAndSubmitInput(ctx, req)
		if err != nil || resp.GetResolvedWorkSessionRef() == "" {
			t.Fatalf("route %s: %v %v", req.RequestId, resp, err)
		}
		return resp.WorkSessionRecord
	}
	desktop := personalDesktop(localappop.OperationAgentSessionRouteSubmit)
	app := testCallerCtx("third.party", "third", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
	private := submit(app, &runtimev1.RouteAndSubmitInputRequest{RequestId: "same", Text: "Trip private", ExplicitWorkSessionRef: "__general_inbox__"})
	inbox := submit(desktop, &runtimev1.RouteAndSubmitInputRequest{RequestId: "same", Text: "Trip ideas", ExplicitWorkSessionRef: "__general_inbox__"})
	followUp := submit(desktop, &runtimev1.RouteAndSubmitInputRequest{RequestId: "next", Text: "More ideas", ExplicitWorkSessionRef: "__general_inbox__"})
	if inbox.WorkSessionRef == private.WorkSessionRef || followUp.WorkSessionRef != inbox.WorkSessionRef {
		t.Fatalf("inbox ownership: %v %v %v", private, inbox, followUp)
	}
	task := submit(desktop, &runtimev1.RouteAndSubmitInputRequest{
		RequestId: "task", ConfirmedHandoffReceiverRef: proto.String("src_one"), EntrySurface: "pc_work_new_session", WorkspaceRoot: "/local/secretfolder", Text: "Trip oldsummary",
	})
	update, err := svc.UpdateSession(personalDesktop(localappop.OperationAgentSessionUpdate), &runtimev1.UpdateSessionRequest{
		WorkSessionRef: task.WorkSessionRef, Title: proto.String("Trip schedule"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(task.GetHandoffReceiver().GetLaunchSelector()) == 0 || task.WorkspaceRoot == "" {
		t.Fatalf("lost local owner fields: %v", task)
	}
	split, err := svc.SplitOrRedirectInput(personalDesktop(localappop.OperationAgentSessionSplitRedirect), &runtimev1.SplitOrRedirectInputRequest{
		RequestId: "private-split", SourceWorkSessionRef: private.WorkSessionRef,
	})
	if err != nil {
		t.Fatal(err)
	}
	hidden := []string{
		private.WorkSessionRef, split.TargetWorkSessionRef,
		submit(testCallerCtx("nimi.desktop", "desktop", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit),
			&runtimev1.RouteAndSubmitInputRequest{RequestId: "manager", EntrySurface: "pc_work_new_session", Text: "Trip managed"}).WorkSessionRef,
		submit(desktop, &runtimev1.RouteAndSubmitInputRequest{RequestId: "channel", EntrySurface: "channel:test", Text: "Trip external"}).WorkSessionRef,
		submit(desktop, &runtimev1.RouteAndSubmitInputRequest{RequestId: "app", EntrySurface: "app.nimi.desktop.tool", Text: "Trip app"}).WorkSessionRef,
		submit(desktop, &runtimev1.RouteAndSubmitInputRequest{
			RequestId: "brief", EntrySurface: "pc_work_handoff", HandoffBriefText: "Trip confidential", ConfirmedHandoffReceiverRef: proto.String("src_one"),
		}).WorkSessionRef,
	}
	want := map[string]*runtimev1.WorkSessionRecord{
		inbox.WorkSessionRef: {WorkSessionRef: inbox.WorkSessionRef, SessionKind: "general_inbox", Title: "Trip ideas", Status: "active",
			CreatedAt: inbox.CreatedAt, UpdatedAt: followUp.UpdatedAt, HeadSeq: followUp.HeadSeq},
		task.WorkSessionRef: {WorkSessionRef: task.WorkSessionRef, SessionKind: "pc_work", Title: "Trip schedule", Status: "queued_body_offline",
			CreatedAt: task.CreatedAt, UpdatedAt: update.WorkSessionRecord.UpdatedAt, ReceiverOnline: proto.Bool(false),
			HandoffReceiver: &runtimev1.PcWorkHandoffReceiver{AppId: "example.worker", DisplayName: "Worker", ActivitySourceRef: "src_one"}},
	}
	for _, caller := range []func(localappop.Operation) context.Context{personalDesktop, personalWeb} {
		get := caller(localappop.OperationAgentSessionGet)
		for _, ref := range hidden {
			if _, err := svc.GetSession(get, &runtimev1.GetSessionRequest{PersonalOnly: proto.Bool(true), WorkSessionRef: ref}); status.Code(err) != codes.NotFound {
				t.Fatalf("private session %s: %v", ref, err)
			}
		}
		for ref, expected := range want {
			detail, err := svc.GetSession(get, &runtimev1.GetSessionRequest{PersonalOnly: proto.Bool(true), WorkSessionRef: ref, IncludeRecentEvents: true})
			if err != nil || !proto.Equal(detail.GetWorkSessionRecord(), expected) || int64(len(detail.RecentEvents)) != expected.HeadSeq {
				t.Fatalf("personal detail: %v %v", detail, err)
			}
		}
		list := caller(localappop.OperationAgentSessionList)
		req := &runtimev1.ListSessionsRequest{PersonalOnly: proto.Bool(true), SearchQuery: "trip", PageSize: 1}
		seen := map[string]bool{}
		for i := 0; i < 2; i++ {
			page, err := svc.ListSessions(list, req)
			if err != nil || len(page.Items) != 1 || page.TotalVisibleCount != 2 || (page.NextPageToken == "") != (i == 1) {
				t.Fatalf("page %d: %v %v", i, page, err)
			}
			item := page.Items[0]
			if seen[item.WorkSessionRef] || !proto.Equal(item, want[item.WorkSessionRef]) {
				t.Fatalf("unexpected record: %v", item)
			}
			seen[item.WorkSessionRef] = true
			req.PageToken = page.NextPageToken
		}
		for _, query := range []string{"secretfolder", "oldsummary", "confidential", "private"} {
			req.SearchQuery = query
			if page, err := svc.ListSessions(list, req); err != nil || !proto.Equal(page, &runtimev1.ListSessionsResponse{}) {
				t.Fatalf("search leaked %q: %v %v", query, page, err)
			}
		}
	}
	native, err := svc.GetSession(personalDesktop(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{WorkSessionRef: inbox.WorkSessionRef, IncludeRecentEvents: true})
	if err != nil || len(native.RecentEvents) != 2 {
		t.Fatalf("local history: %v %v", native, err)
	}
	other, _ := accountservice.AuthorizedLocalAppDecisionFromContext(personalWeb(localappop.OperationAgentSessionList))
	other.AccountID = "acct-2"
	page, err := svc.ListSessions(accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), other), &runtimev1.ListSessionsRequest{PersonalOnly: proto.Bool(true)})
	if err != nil || page.TotalVisibleCount != 0 {
		t.Fatalf("cross-account session: %v %v", page, err)
	}
	fileOnly := submit(desktop, &runtimev1.RouteAndSubmitInputRequest{
		RequestId: "files", ConfirmedHandoffReceiverRef: proto.String("src_one"), EntrySurface: "pc_work_new_session", WorkspaceRoot: "/local/secretfolder", AttachmentPaths: []string{"note.txt"},
	})
	detail, err := svc.GetSession(personalWeb(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
		PersonalOnly: proto.Bool(true), WorkSessionRef: fileOnly.WorkSessionRef,
	})
	if err != nil || detail.GetWorkSessionRecord().GetTitle() != "Untitled Session" {
		t.Fatalf("file-only task exposed the local directory: %v %v", detail, err)
	}
}
