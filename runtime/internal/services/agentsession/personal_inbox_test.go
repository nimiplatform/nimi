package agentsession

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func inboxHandle(_ context.Context, decision accountservice.LocalAppCallerDecision, handle string, currentOnly bool) (string, error) {
	if !currentOnly || handle != "handle-"+decision.RegisteredAppSubject {
		return "", status.Error(codes.PermissionDenied, "current handle required")
	}
	return "local-private", nil
}

func inboxQuestion(subject, id string) *runtimev1.RouteAndSubmitInputRequest {
	return &runtimev1.RouteAndSubmitInputRequest{
		PersonalOnly: proto.Bool(true), AgentHandle: "handle-" + subject, RequestId: id,
		ExplicitWorkSessionRef: "__general_inbox__", Text: "Trip ideas",
	}
}

func TestPersonalInboxAdmissionAndNoPromotion(t *testing.T) {
	svc := personalServiceWithReceiver(t)
	svc.SetAgentHandleResolver(inboxHandle)
	web := personalWeb(localappop.OperationAgentSessionRouteSubmit)
	for _, change := range []func(*runtimev1.RouteAndSubmitInputRequest){
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.ExplicitWorkSessionRef = "" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.ExplicitWorkSessionRef = "existing-pc" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.EntrySurface = "pc_work_new_session" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.EntrySurface = "channel:external" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.WorkspaceRoot = "/local" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.WorkspaceWritable = true },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.AttachmentPaths = []string{"local.txt"} },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.CardSourceSessionRef = "source" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.CardSourceMaxSeq = 1 },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.HandoffBriefText = "secret" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.ConfirmedHandoffReceiverRef = proto.String("") },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.SelectedCandidateRef = "candidate" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.ReplyToMessageRef = "reply" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.DelegationObjectId = "delegation" },
		func(q *runtimev1.RouteAndSubmitInputRequest) { q.TrustTierHint = "trusted" },
	} {
		q := inboxQuestion("web", "first")
		change(q)
		if _, err := svc.RouteAndSubmitInput(web, q); status.Code(err) != codes.InvalidArgument {
			t.Fatalf("unexpected submission result for %v: %v", q, err)
		}
	}
	for _, handle := range []string{"local-private", "agent_binding_123", "handle-desktop"} {
		q := inboxQuestion("web", "first")
		q.AgentHandle = handle
		if _, err := svc.RouteAndSubmitInput(web, q); status.Code(err) != codes.PermissionDenied {
			t.Fatalf("accepted stale or non-handle selector %q: %v", handle, err)
		}
	}
	var ref string
	for _, id := range []string{"first", "second", "third", "fourth", "fifth"} {
		q := inboxQuestion("web", id)
		resp, err := svc.RouteAndSubmitInput(web, q)
		if err != nil || resp.SessionKind != "general_inbox" || resp.Deduplicated || resp.GetTurnRef() == "" ||
			resp.OutboxId != "" || resp.HandoffReceiver != nil || resp.OwnerBodyKind != "" || resp.RouteReason != "" ||
			resp.EffectivePermissionMode != "" || (ref != "" && resp.ResolvedWorkSessionRef != ref) {
			t.Fatalf("inbox %q: %v %v", id, resp, err)
		}
		ref = resp.ResolvedWorkSessionRef
	}
	page, err := svc.ListSessions(personalDesktop(localappop.OperationAgentSessionList), &runtimev1.ListSessionsRequest{})
	if err != nil || page.TotalVisibleCount != 1 || page.Items[0].HeadSeq != 5 {
		t.Fatalf("unexpected work or duplicated messages: %v %v", page, err)
	}
}

func TestReadCurrentPersonalInboxAcrossTerminals(t *testing.T) {
	start := time.Now().UTC().Add(-3 * time.Hour)
	var elapsed atomic.Int64
	svc := newStage2Service(t, Options{
		Now: func() time.Time { return start.Add(time.Duration(elapsed.Load())) }, AgentHandleResolver: inboxHandle,
	})
	desktop := personalDesktop(localappop.OperationAgentSessionGet)
	get := &runtimev1.GetSessionRequest{
		PersonalOnly: proto.Bool(true), InboxAgentHandle: proto.String("handle-desktop"), IncludeRecentEvents: true,
	}
	read := func() *runtimev1.GetSessionResponse {
		t.Helper()
		resp, err := svc.GetSession(desktop, get)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	if read().WorkSessionRecord != nil {
		t.Fatal("reading an empty inbox created a session")
	}
	web := personalWeb(localappop.OperationAgentSessionRouteSubmit)
	ask := func(id string) *runtimev1.RouteAndSubmitInputResponse {
		t.Helper()
		elapsed.Add(int64(time.Second))
		resp, err := svc.RouteAndSubmitInput(web, inboxQuestion("web", id))
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	first := ask("first")
	for _, id := range []string{"2", "3", "4", "5", "6", "7", "8", "9", "10"} {
		ask(id)
	}
	snapshot := read()
	if snapshot.WorkSessionRecord.GetWorkSessionRef() != first.ResolvedWorkSessionRef ||
		len(snapshot.RecentEvents) != 10 || snapshot.WorkSessionRecord.GetHeadSeq() != 10 {
		t.Fatalf("last turn must remain observable: %v", snapshot)
	}
	next := ask("next")
	if next.ResolvedWorkSessionRef == first.ResolvedWorkSessionRef || read().WorkSessionRecord.GetWorkSessionRef() != next.ResolvedWorkSessionRef {
		t.Fatal("a new submission must roll the inbox forward")
	}
	get.WorkSessionRef = first.ResolvedWorkSessionRef
	if _, err := svc.GetSession(desktop, get); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("mixed selectors: %v", err)
	}
	get.WorkSessionRef = ""
	if _, err := svc.GetSession(personalWeb(localappop.OperationAgentSessionGet), get); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("accepted another client's handle: %v", err)
	}
	if _, err := svc.UpdateSession(personalDesktop(localappop.OperationAgentSessionUpdate), &runtimev1.UpdateSessionRequest{
		WorkSessionRef: next.ResolvedWorkSessionRef, Status: proto.String("archived"),
	}); err != nil {
		t.Fatal(err)
	}
	if read().WorkSessionRecord != nil {
		t.Fatal("archiving the current window resurfaced the previous ten turns")
	}
	ask("fresh")
	elapsed.Add(int64(2*time.Hour + time.Second))
	if read().WorkSessionRecord != nil {
		t.Fatal("reopened an expired inbox")
	}
}

func TestPersonalInboxCannotSplitThePreviousQuestionWhenTheLastOneMoved(t *testing.T) {
	svc := personalServiceWithReceiver(t)
	svc.SetAgentHandleResolver(inboxHandle)
	submit := personalWeb(localappop.OperationAgentSessionRouteSubmit)
	var ref string
	for _, text := range []string{"Old question", "Displayed question"} {
		question := inboxQuestion("web", text)
		question.Text = text
		receipt, err := svc.RouteAndSubmitInput(submit, question)
		if err != nil {
			t.Fatal(err)
		}
		ref = receipt.ResolvedWorkSessionRef
	}
	split := personalDesktop(localappop.OperationAgentSessionSplitRedirect)
	req := &runtimev1.SplitOrRedirectInputRequest{RequestId: "transfer", SourceWorkSessionRef: ref, SourceEventSeq: 2, ConfirmedHandoffReceiverRef: proto.String("src_one"), PersonalOnly: proto.Bool(true), AgentHandle: "handle-desktop"}
	first, err := svc.SplitOrRedirectInput(split, req)
	if err != nil || first.WorkSessionRecord.GetTitle() != "Displayed question" {
		t.Fatalf("split before reply: %v %v", first, err)
	}
	repeated, err := svc.SplitOrRedirectInput(split, req)
	if err != nil || repeated.TargetWorkSessionRef != first.TargetWorkSessionRef {
		t.Fatalf("receipt replay: %v %v", repeated, err)
	}
	req.RequestId = "again"
	if _, err = svc.SplitOrRedirectInput(split, req); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("split silently substituted a different question: %v", err)
	}
	events, err := svc.store.listRecentBrainEvents(t.Context(), ref, 2, 2)
	if err != nil || len(events) != 2 || events[0].MovedToWorkSessionRef != "" || events[1].MovedToWorkSessionRef != first.TargetWorkSessionRef {
		t.Fatalf("unexpected move: %v %v", events, err)
	}
}

func TestPersonalInboxTurnStopAndRecovery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.db")
	ready := make(chan struct{})
	executor := func(ctx context.Context, in BrainTurnExecutionInput, emit func(string, string, bool) error) error {
		switch in.UserText {
		case "answer":
			select {
			case <-ready:
			case <-ctx.Done():
				return ctx.Err()
			}
			if err := emit("text_delta", `{"delta":"OK","private":"path"}`, false); err != nil {
				return err
			}
			return emit("assistant_message", `{"text":"OK!","attachmentPaths":["private"]}`, true)
		case "fail":
			return errors.New("private /local/secret")
		}
		<-ctx.Done()
		return emit("assistant_message", `{"text":"late"}`, true)
	}
	svc := newStage2Service(t, Options{DBPath: path, AgentHandleResolver: inboxHandle, BrainTurnExecutor: executor})
	submit := func(caller func(localappop.Operation) context.Context, req *runtimev1.RouteAndSubmitInputRequest) *runtimev1.RouteAndSubmitInputResponse {
		t.Helper()
		r, err := svc.RouteAndSubmitInput(caller(localappop.OperationAgentSessionRouteSubmit), req)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	first := submit(personalWeb, inboxQuestion("web", "same"))
	second := submit(personalDesktop, inboxQuestion("desktop", "same"))
	ref := first.ResolvedWorkSessionRef
	if second.GetTurnRef() == first.GetTurnRef() || second.ResolvedWorkSessionRef != ref || second.WorkSessionRecord.HeadSeq != 3 {
		t.Fatalf("cross-terminal identity: %v %v", first, second)
	}
	stop := func(expected string, want bool) {
		t.Helper()
		r, err := svc.StopBrainSessionTurn(personalWeb(localappop.OperationAgentSessionBrainTurnStop),
			&runtimev1.StopBrainSessionTurnRequest{WorkSessionRef: ref, ExpectedTurnRef: expected, PersonalOnly: proto.Bool(true)})
		if expected == "" && status.Code(err) == codes.InvalidArgument {
			return
		}
		if expected == "" || err != nil || r.Stopped != want {
			t.Fatalf("stop %q: %v %v", expected, r, err)
		}
	}
	stop("", false)
	stop("same", false)
	stop(first.GetTurnRef(), false)
	stop(second.GetTurnRef(), true)
	stop(second.GetTurnRef(), false)
	answer := inboxQuestion("web", "third")
	answer.Text = "answer"
	third := submit(personalWeb, answer)
	ctx, cancel := context.WithTimeout(personalDesktop(localappop.OperationAgentSessionBrainEventsSubscribe), 3*time.Second)
	defer cancel()
	stream := &fakeBrainEventStream{ctx: ctx, cancel: cancel, target: 3}
	stream.beforeSend = func(ev *runtimev1.BrainSessionEventEnvelope) error {
		if ev.EventType == "user_message" {
			close(ready)
		}
		return nil
	}
	if err := svc.SubscribeBrainSessionEvents(&runtimev1.SubscribeBrainSessionEventsRequest{
		WorkSessionRef: ref, AfterSeq: third.WorkSessionRecord.HeadSeq - 1, PersonalOnly: proto.Bool(true),
	}, stream); !errors.Is(err, context.Canceled) {
		t.Fatalf("subscription: %v", err)
	}
	for i, kind := range []string{"user_message", "text_delta", "assistant_message"} {
		event := stream.events[i]
		fields := map[string]string{"requestId": "third", "turnRef": third.GetTurnRef()}
		if i == 1 {
			fields["delta"] = "OK"
		} else {
			fields["text"] = []string{"answer", "", "OK!"}[i]
		}
		var payload map[string]string
		if event.EventType != kind || event.Seq != []int64{5, 0, 6}[i] || json.Unmarshal([]byte(event.PayloadJson), &payload) != nil || !maps.Equal(payload, fields) {
			t.Fatalf("unexpected %s: %v", kind, event)
		}
	}
	stop(third.GetTurnRef(), false)
	failing := inboxQuestion("web", "fourth")
	failing.Text = "fail"
	submit(personalWeb, failing)
	svc.brainTurnsWg.Wait()
	if err := svc.Close(); err != nil {
		t.Fatal(err)
	}
	svc = newStage2Service(t, Options{DBPath: path, AgentHandleResolver: inboxHandle})
	replay := submit(personalWeb, answer)
	if !replay.Deduplicated || replay.GetTurnRef() != third.GetTurnRef() || replay.OwnerBodyKind != "" {
		t.Fatalf("receipt after restart: %v", replay)
	}
	detail, err := svc.GetSession(personalWeb(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
		WorkSessionRef: ref, IncludeRecentEvents: true, PersonalOnly: proto.Bool(true),
	})
	if err != nil || len(detail.RecentEvents) != 8 || detail.WorkSessionRecord.HeadSeq != 8 {
		t.Fatalf("history after restart: %v %v", detail, err)
	}
	for i, kind := range []string{"user_message", "turn_stopped", "user_message", "turn_stopped", "user_message", "assistant_message", "user_message", "turn_error"} {
		ev := detail.RecentEvents[i]
		if ev.Seq != int64(i+1) || ev.EventType != kind || strings.Contains(ev.PayloadJson, "private") || strings.Contains(ev.PayloadJson, "late") ||
			!strings.Contains(ev.PayloadJson, detail.RecentEvents[i/2*2].EventId) {
			t.Fatalf("unexpected history event: %v", ev)
		}
	}
}

func TestInterruptedPersonalInboxDoesNotReplayAfterRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.db")
	started := make(chan struct{}, 2)
	start := time.Now().Add(-3 * time.Hour)
	options := Options{DBPath: path, AgentHandleResolver: inboxHandle, Now: func() time.Time { return start },
		BrainTurnExecutor: func(ctx context.Context, _ BrainTurnExecutionInput, _ func(string, string, bool) error) error {
			started <- struct{}{}
			<-ctx.Done()
			return ctx.Err()
		},
	}
	first := newStage2Service(t, options)
	resp, err := first.RouteAndSubmitInput(personalWeb(localappop.OperationAgentSessionRouteSubmit), inboxQuestion("web", "lost"))
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("turn did not start")
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	options.Now = time.Now
	for i := 0; i < 2; i++ {
		reopened := newStage2Service(t, options)
		current, err := reopened.GetSession(personalDesktop(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
			InboxAgentHandle: proto.String("handle-desktop"), PersonalOnly: proto.Bool(true),
		})
		if err != nil || current.WorkSessionRecord != nil {
			t.Fatalf("host recovery reopened an expired inbox: %v %v", current, err)
		}
		detail, err := reopened.GetSession(personalDesktop(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
			WorkSessionRef: resp.ResolvedWorkSessionRef, PersonalOnly: proto.Bool(true), IncludeRecentEvents: true,
		})
		if err != nil || len(detail.RecentEvents) != 2 || detail.RecentEvents[1].EventType != "turn_error" ||
			!strings.Contains(detail.RecentEvents[1].PayloadJson, resp.GetTurnRef()) ||
			!strings.Contains(detail.RecentEvents[1].PayloadJson, "AI_EXECUTION_INTERRUPTED") {
			t.Fatalf("interrupted turn: %v %v", detail, err)
		}
		if err := reopened.Close(); err != nil {
			t.Fatal(err)
		}
		if len(started) > 0 {
			t.Fatal("reopening restarted the model")
		}
	}
}

func TestPersonalInboxPublisherIsolationAndReceipt(t *testing.T) {
	svc := newPersonalWorkService(t)
	op := localappop.OperationAgentSessionRouteSubmit
	question := &runtimev1.RouteAndSubmitInputRequest{
		RequestId: "same", AgentHandle: "local-private", ExplicitWorkSessionRef: "__general_inbox__", Text: "Shared question",
	}
	first, err := svc.RouteAndSubmitInput(personalDesktop(op), question)
	if err != nil {
		t.Fatal(err)
	}
	manager := testCallerCtxWithDomains("manager", "manager", DomainAgentLocal, op, DomainAgentLocal, DomainAgentSessionManage)
	private, err := svc.RouteAndSubmitInput(manager, question)
	if err != nil || private.GetResolvedWorkSessionRef() == first.ResolvedWorkSessionRef {
		t.Fatalf("native manager question entered the personal inbox: %v %v", private, err)
	}
	receipt, err := svc.LookupSessionSubmission(personalDesktop(localappop.OperationAgentSessionSubmissionLookup),
		&runtimev1.LookupSessionSubmissionRequest{RequestId: question.RequestId})
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := svc.GetSession(personalWeb(localappop.OperationAgentSessionGet), &runtimev1.GetSessionRequest{
		PersonalOnly: proto.Bool(true), IncludeRecentEvents: true, InboxAgentHandle: proto.String("handle-web"),
	})
	if err != nil || len(snapshot.RecentEvents) != 1 || snapshot.RecentEvents[0].EventId != receipt.GetSubmission().GetTurnRef() {
		t.Fatalf("unexpected shared history or receipt: %v %v %v", snapshot, receipt, err)
	}
}

func TestConcurrentPersonalFirstQuestionsAndTerminalRace(t *testing.T) {
	finish := make(chan struct{})
	svc := newStage2Service(t, Options{AgentHandleResolver: inboxHandle,
		BrainTurnExecutor: func(ctx context.Context, _ BrainTurnExecutionInput, emit func(string, string, bool) error) error {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-finish:
				return emit("assistant_message", `{"text":"finished"}`, true)
			}
		},
	})
	submitted := make(chan *runtimev1.RouteAndSubmitInputResponse, 2)
	submit := func(ctx context.Context, subject string) {
		resp, err := svc.RouteAndSubmitInput(ctx, inboxQuestion(subject, "shared"))
		if err != nil {
			t.Errorf("submit %s: %v", subject, err)
		}
		submitted <- resp
	}
	go submit(personalWeb(localappop.OperationAgentSessionRouteSubmit), "web")
	go submit(personalDesktop(localappop.OperationAgentSessionRouteSubmit), "desktop")
	first, last := <-submitted, <-submitted
	if first.GetWorkSessionRecord().GetHeadSeq() > last.GetWorkSessionRecord().GetHeadSeq() {
		first, last = last, first
	}
	if first.GetWorkSessionRecord().GetHeadSeq() != 1 || last.GetWorkSessionRecord().GetHeadSeq() != 3 ||
		first.ResolvedWorkSessionRef != last.ResolvedWorkSessionRef || first.GetTurnRef() == last.GetTurnRef() {
		t.Fatalf("concurrent questions: %v %v", first, last)
	}
	events, err := svc.store.listRecentBrainEvents(t.Context(), first.ResolvedWorkSessionRef, first.WorkSessionRecord.HeadSeq, 50)
	if err != nil || len(events) != 1 || events[0].EventId != first.GetTurnRef() {
		t.Fatalf("first snapshot crossed its head: %v %v", events, err)
	}
	close(finish)
	stop, err := svc.StopBrainSessionTurn(personalDesktop(localappop.OperationAgentSessionBrainTurnStop), &runtimev1.StopBrainSessionTurnRequest{
		WorkSessionRef: last.ResolvedWorkSessionRef, ExpectedTurnRef: last.GetTurnRef(), PersonalOnly: proto.Bool(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.brainTurnsWg.Wait()
	events, err = svc.store.ListBrainEvents(t.Context(), last.ResolvedWorkSessionRef, 0, 0, 50)
	want := "assistant_message"
	if stop.Stopped {
		want = "turn_stopped"
	}
	if err != nil || len(events) != 4 || events[1].EventType != "turn_stopped" || events[3].EventType != want {
		t.Fatalf("unexpected terminal order: %v %v", events, err)
	}
}

func TestPersonalInboxRecallAndObjectVisibility(t *testing.T) {
	svc := personalServiceWithReceiver(t)
	submit := func(ctx context.Context, id, text string) *runtimev1.WorkSessionRecord {
		t.Helper()
		r, err := svc.RouteAndSubmitInput(ctx, &runtimev1.RouteAndSubmitInputRequest{AgentHandle: "local-private", RequestId: id, Text: text, EntrySurface: "pc_work_new_session", ConfirmedHandoffReceiverRef: proto.String("src_one")})
		if err != nil {
			t.Fatal(err)
		}
		return r.WorkSessionRecord
	}
	op := localappop.OperationAgentSessionRouteSubmit
	private := submit(testCallerCtx("third", "subj-other", DomainAgentLocal, op), "private", "private title")
	task := submit(personalDesktop(op), "public", "shared title")
	if _, err := svc.store.writeDB.Exec("UPDATE runtime_session SET latest_receipt_json=? WHERE work_session_ref=?", `{"path":"private/local"}`, task.WorkSessionRef); err != nil {
		t.Fatal(err)
	}
	for _, caller := range []func(localappop.Operation) context.Context{personalDesktop, personalWeb} {
		decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(caller(op))
		in := BrainTurnExecutionInput{CallerDecision: decision, Session: &runtimev1.WorkSessionRecord{
			AgentBinding: "local-private", PublisherScopeKey: personalScopeKey, SessionKind: "general_inbox", TrustTier: "trusted", OwnerBodyKind: "brain",
		}}
		keys, err := svc.EligibleOfflineRecallSlotKeys(t.Context(), in)
		if err != nil || !slices.Equal(keys, []string{"session_ref:" + task.WorkSessionRef}) {
			t.Fatalf("eligible slots for %v: %v %v", decision.AppID, keys, err)
		}
		frame, included, err := svc.BuildOfflineSessionRecallInjection(t.Context(), in, []OfflineRecallPointer{
			{WorkSessionRef: private.WorkSessionRef, Score: 2}, {WorkSessionRef: task.WorkSessionRef, Score: 1},
		})
		if err != nil || !slices.Equal(included, []string{task.WorkSessionRef}) || strings.Contains(frame, "private") || !strings.Contains(frame, "shared title") {
			t.Fatalf("injection for %v: %s %v %v", decision.AppID, frame, included, err)
		}
		for _, ref := range []string{private.WorkSessionRef, task.WorkSessionRef} {
			if _, err := svc.StopBrainSessionTurn(caller(localappop.OperationAgentSessionBrainTurnStop), &runtimev1.StopBrainSessionTurnRequest{
				WorkSessionRef: ref, ExpectedTurnRef: "unknown", PersonalOnly: proto.Bool(true),
			}); status.Code(err) != codes.NotFound {
				t.Fatalf("stop outside inbox: %v", err)
			}
			ctx, cancel := context.WithTimeout(caller(localappop.OperationAgentSessionBrainEventsSubscribe), time.Second)
			err := svc.SubscribeBrainSessionEvents(&runtimev1.SubscribeBrainSessionEventsRequest{
				WorkSessionRef: ref, PersonalOnly: proto.Bool(true),
			}, &fakeBrainEventStream{ctx: ctx})
			cancel()
			if status.Code(err) != codes.NotFound {
				t.Fatalf("events outside inbox: %v", err)
			}
		}
	}
}
