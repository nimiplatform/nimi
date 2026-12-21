package runtimeagent

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestLocalAppMemoryMethodsFailTypedWhenOwnerUnavailable(t *testing.T) {
	svc, accountID, localAgentRef := newLocalAppConfigureTestService(t)
	svc.cognitionMemoryFacade = nil

	tests := []struct {
		name      string
		operation accountservice.LocalAppOperation
		invoke    func(context.Context, string) error
	}{
		{
			name:      "inspect",
			operation: accountservice.LocalAppOperationMemoryInspect,
			invoke: func(ctx context.Context, handle string) error {
				_, err := svc.InspectLocalAppAgentMemory(ctx, &runtimev1.InspectLocalAppAgentMemoryRequest{AgentHandle: handle})
				return err
			},
		},
		{
			name:      "correct",
			operation: accountservice.LocalAppOperationMemoryCorrect,
			invoke: func(ctx context.Context, handle string) error {
				_, err := svc.CorrectLocalAppAgentMemory(ctx, &runtimev1.CorrectLocalAppAgentMemoryRequest{AgentHandle: handle, MemoryId: "memory-a", CorrectedContent: "corrected content"})
				return err
			},
		},
		{
			name:      "forget",
			operation: accountservice.LocalAppOperationMemoryForget,
			invoke: func(ctx context.Context, handle string) error {
				_, err := svc.ForgetLocalAppAgentMemory(ctx, &runtimev1.ForgetLocalAppAgentMemoryRequest{AgentHandle: handle, MemoryIds: []string{"memory-a"}, Confirmed: true})
				return err
			},
		},
		{
			name:      "switch",
			operation: accountservice.LocalAppOperationMemorySwitch,
			invoke: func(ctx context.Context, handle string) error {
				_, err := svc.SetLocalAppAgentMemoryEnabled(ctx, &runtimev1.SetLocalAppAgentMemoryEnabledRequest{AgentHandle: handle, Enabled: true})
				return err
			},
		},
		{
			name:      "delete-all",
			operation: accountservice.LocalAppOperationMemoryDelete,
			invoke: func(ctx context.Context, handle string) error {
				_, err := svc.DeleteAllLocalAppAgentMemory(ctx, &runtimev1.DeleteAllLocalAppAgentMemoryRequest{AgentHandle: handle, Confirmed: true})
				return err
			},
		},
	}

	for index, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			decision, ctx := localAppConfigureContext(test.operation, byte(0x61+index), accountID)
			handle := mintLocalAppAgentHandle(decision, localAgentRef)
			err := test.invoke(ctx, handle)
			if status.Code(err) != codes.Unavailable {
				t.Fatalf("status = %s, want Unavailable; err=%v", status.Code(err), err)
			}
			reason, ok := grpcerr.ExtractReasonCode(err)
			if !ok || reason != runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE {
				t.Fatalf("reason = %s ok=%v, want LOCAL_APP_OWNER_UNAVAILABLE; err=%v", reason, ok, err)
			}
		})
	}
}

func TestLocalAppMemoryInspectCarriesSeekPagination(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	localAgentRef := testRuntimeAgentLocalRef("agent-alpha")
	for _, content := range []string{"I prefer cedar forests", "I prefer jasmine tea", "I prefer quiet mornings"} {
		seedCognitionMemoryForTerminationTest(t, svc, localAgentRef, content)
	}
	decision, ctx := localAppConfigureContext(accountservice.LocalAppOperationMemoryInspect, 0x71, "user-1")
	handle := mintLocalAppAgentHandle(decision, localAgentRef)
	first, err := svc.InspectLocalAppAgentMemory(ctx, &runtimev1.InspectLocalAppAgentMemoryRequest{AgentHandle: handle, Limit: 2})
	if err != nil || len(first.GetProjection().GetItems()) != 2 || first.GetProjection().GetNextPageToken() == "" {
		t.Fatalf("first Memory page: response=%+v err=%v", first, err)
	}
	second, err := svc.InspectLocalAppAgentMemory(ctx, &runtimev1.InspectLocalAppAgentMemoryRequest{AgentHandle: handle, Limit: 2, PageToken: first.GetProjection().GetNextPageToken()})
	if err != nil || len(second.GetProjection().GetItems()) != 1 || second.GetProjection().GetNextPageToken() != "" {
		t.Fatalf("second Memory page: response=%+v err=%v", second, err)
	}
	seen := map[string]struct{}{}
	for _, item := range append(first.GetProjection().GetItems(), second.GetProjection().GetItems()...) {
		if _, duplicate := seen[item.GetMemoryId()]; duplicate {
			t.Fatalf("Memory pagination duplicated %q", item.GetMemoryId())
		}
		seen[item.GetMemoryId()] = struct{}{}
	}
	if len(seen) != 3 {
		t.Fatalf("Memory pagination returned %d unique items, want 3", len(seen))
	}
}

func TestLocalAppMemoryInspectProjectsSessionPointersAndForgetsLink(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	agent := testRuntimeAgentLocalRef("agent-alpha")
	const fact = "I prefer jasmine tea"
	const topic = "Review the release checklist"
	seedCognitionMemoryForTerminationTest(t, svc, agent, fact)
	facade := svc.cognitionMemoryFacade
	for ref, summary := range map[string]string{"ws_open": topic, "ws_named": ""} {
		committed, err := facade.CommitSessionPointer(context.Background(), "delivery-"+ref, agent, ref, "completed", summary, "os.pc.workspace", time.Now())
		if err != nil || !committed {
			t.Fatalf("commit pointer %s: committed=%v err=%v", ref, committed, err)
		}
	}
	facade.SetSessionRestrictionChecker(func(_ context.Context, localAgentRef, ref string) (bool, error) {
		if localAgentRef != agent || ref != "ws_open" {
			t.Fatalf("unexpected session check for %q / %q", localAgentRef, ref)
		}
		return false, nil
	})

	decision, ctx := localAppConfigureContext(accountservice.LocalAppOperationMemoryInspect, 0x72, "user-1")
	handle := mintLocalAppAgentHandle(decision, agent)
	const link = "A work session is linked to this companion."
	want := map[string]string{fact: "Committed user message", topic: "Work session", link: "Work session link"}
	var token, linkID string
	for page, size := range []int{2, 1} {
		res, err := svc.InspectLocalAppAgentMemory(ctx, &runtimev1.InspectLocalAppAgentMemoryRequest{AgentHandle: handle, Limit: 2, PageToken: token})
		projection := res.GetProjection()
		token = projection.GetNextPageToken()
		if err != nil || projection.GetCurrentCount() != 3 || len(projection.GetItems()) != size || (token != "") != (page == 0) {
			t.Fatalf("page %d: response=%+v err=%v", page, res, err)
		}
		for _, item := range projection.GetItems() {
			source, ok := want[item.GetContent()]
			if !ok || item.GetSourceExplanation() != source {
				t.Errorf("unexpected Memory item: %+v", item)
			}
			delete(want, item.GetContent())
			if item.GetContent() == link {
				linkID = item.GetMemoryId()
			}
		}
	}
	if linkID == "" || len(want) != 0 {
		t.Fatalf("missing link ID or Memory items: %v", want)
	}
	raw, err := facade.Inspect(ctx, cognitionmemory.InspectIntent{LocalAgentRef: agent})
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range raw.Items {
		if item.MemoryRef == linkID && item.Content != "" {
			t.Fatalf("public description persisted as a session topic: %q", item.Content)
		}
	}

	decision, ctx = localAppConfigureContext(accountservice.LocalAppOperationMemoryForget, 0x73, "user-1")
	forgot, err := svc.ForgetLocalAppAgentMemory(ctx, &runtimev1.ForgetLocalAppAgentMemoryRequest{
		AgentHandle: mintLocalAppAgentHandle(decision, agent), MemoryIds: []string{linkID}, Confirmed: true,
	})
	if err != nil || len(forgot.GetAffectedMemoryIds()) != 1 || forgot.GetAffectedMemoryIds()[0] != linkID || forgot.GetProjection().GetCurrentCount() != 2 {
		t.Fatalf("forget session link: response=%+v err=%v", forgot, err)
	}
	for _, item := range forgot.GetProjection().GetItems() {
		if item.GetMemoryId() == linkID || (item.GetContent() == topic && item.GetSourceExplanation() != "Work session") {
			t.Fatalf("unexpected item after forgetting link: %+v", item)
		}
	}
}

func TestLocalAppMemoryCorrectionRequiresReadableSessionTopic(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	agent := testRuntimeAgentLocalRef("agent-alpha")
	facade := svc.cognitionMemoryFacade
	ctx := context.Background()
	seedCognitionMemoryForTerminationTest(t, svc, agent, "I prefer green tea")
	for _, ref := range []string{"empty", "restricted", "missing", "open"} {
		content := "Original topic"
		if ref == "empty" {
			content = ""
		}
		ok, err := facade.CommitSessionPointer(ctx, "delivery-"+ref, agent, ref, "completed", content, "os.pc.workspace", time.Now())
		if err != nil || !ok {
			t.Fatalf("commit %s: %v, %v", ref, ok, err)
		}
	}
	facade.SetSessionRestrictionChecker(func(_ context.Context, localAgent, ref string) (bool, error) {
		if localAgent != agent {
			t.Fatalf("unexpected agent %q", localAgent)
		}
		if ref == "missing" {
			return false, errors.New("session unavailable")
		}
		return ref == "restricted", nil
	})
	page, err := facade.Inspect(ctx, cognitionmemory.InspectIntent{LocalAgentRef: agent})
	if err != nil || len(page.Items) != 5 {
		t.Fatalf("initial inspection: %+v, %v", page, err)
	}
	ids := map[string]string{}
	for _, item := range page.Items {
		ids[item.SlotKey] = item.MemoryRef
	}
	correct := func(slot, content string) (*runtimev1.CorrectLocalAppAgentMemoryResponse, error) {
		d, caller := localAppConfigureContext(accountservice.LocalAppOperationMemoryCorrect, 0x74, "user-1")
		return svc.CorrectLocalAppAgentMemory(caller, &runtimev1.CorrectLocalAppAgentMemoryRequest{
			AgentHandle: mintLocalAppAgentHandle(d, agent), MemoryId: ids[slot], CorrectedContent: content,
		})
	}

	const private = "violetcanarytestword"
	for _, ref := range []string{"empty", "restricted", "missing"} {
		res, err := correct("session_ref:"+ref, private)
		if reason, ok := grpcerr.ExtractReasonCode(err); res != nil || status.Code(err) != codes.PermissionDenied || !ok || reason != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
			t.Errorf("correction of %s: %+v, %v", ref, res, err)
		}
	}
	var facts, deliveries int
	err = svc.backend.DB().QueryRow(`SELECT (SELECT count(*) FROM runtime_cognition_memory_committed_correction),
		(SELECT count(*) FROM runtime_cognition_memory_outbox WHERE event_kind = 'correction_committed')`).Scan(&facts, &deliveries)
	if err != nil || facts != 0 || deliveries != 0 {
		t.Fatalf("denied corrections persisted: facts=%d deliveries=%d err=%v", facts, deliveries, err)
	}
	recalled, err := facade.Recall(ctx, cognitionmemory.RecallIntent{LocalAgentRef: agent, NoModelWork: true, Query: private, ScopeTags: []string{memoryv1.ScopeTagSessionPointer}})
	if err != nil || recalled.Outcome != memoryv1.OutcomeNoHits {
		t.Fatalf("denied corrections indexed: %+v, %v", recalled, err)
	}
	for slot, content := range map[string]string{"": "I prefer black tea", "session_ref:open": "Revised topic"} {
		res, err := correct(slot, content)
		if err != nil || res.GetOutcome() != runtimev1.CognitionMemoryOutcome_COGNITION_MEMORY_OUTCOME_ADMITTED || len(res.GetAffectedMemoryIds()) != 1 {
			t.Fatalf("correct %q: %+v, %v", slot, res, err)
		}
		var visible bool
		for _, item := range res.GetProjection().GetItems() {
			if item.GetMemoryId() == res.GetAffectedMemoryIds()[0] && item.GetContent() == content {
				visible = true
			}
		}
		if !visible {
			t.Fatalf("corrected %q content was not visible", slot)
		}
	}
}
