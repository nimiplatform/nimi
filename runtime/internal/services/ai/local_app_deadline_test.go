package ai

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
)

func TestLocalAppDeadlineRequiresToolsForExtraTime(t *testing.T) {
	svc := newTestService(nil)
	for _, tc := range []struct {
		ms    int32
		tools bool
	}{
		{-1, false}, {120001, false}, {300001, true},
	} {
		spec := validLocalAppTextTurnSpec()
		if tc.tools {
			spec.Tools = []*runtimev1.ToolSpec{localAppLookupTool(t)}
		}
		stream := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
		err := svc.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{Spec: spec, TimeoutMs: tc.ms}, stream)
		assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		if len(stream.events) > 0 {
			t.Fatal("invalid deadline started a stream")
		}
		_, err = svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), &runtimev1.ExecuteLocalAppScenarioRequest{
			Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: spec}, TimeoutMs: tc.ms,
		})
		assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	req := validLocalAppEmbedExecuteRequest()
	req.TimeoutMs = 300000
	_, err := svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), req)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
}

func TestLocalAppDeadlineIncludesAdmissionAndPreservesEarlierCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		ctx := localAppTextTurnContext()
		spec := &runtimev1.TextGenerateScenarioSpec{Tools: []*runtimev1.ToolSpec{localAppLookupTool(t)}}
		time.Sleep(16 * time.Second)
		call, cancel, err := localAppCallDeadline(ctx, start, 300000, spec)
		if err != nil {
			t.Fatal(err)
		}
		defer cancel()
		when, ok := call.Deadline()
		if !ok || when.Sub(start) != 5*time.Minute {
			t.Fatalf("deadline after %s", when.Sub(start))
		}
		child, release := context.WithTimeout(call, 5*time.Minute)
		defer release()
		time.Sleep(284 * time.Second)
		synctest.Wait()
		if !errors.Is(child.Err(), context.DeadlineExceeded) {
			t.Fatalf("child reset the deadline: %v", child.Err())
		}

		parent, stop := context.WithCancel(ctx)
		shorter, done, err := localAppCallDeadline(parent, time.Now(), 120000, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer done()
		stop()
		if !errors.Is(shorter.Err(), context.Canceled) {
			t.Fatalf("got %v", shorter.Err())
		}
		ordinary, finish, err := localAppCallDeadline(ctx, start, 0, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer finish()
		if _, ok := ordinary.Deadline(); ok {
			t.Fatal("omitted deadline changed the default")
		}
	})
}

// The clock is virtual. The normal App admission, scheduler, stream timers,
// tool activity observer and public projection all run in this test.
func TestExtendedAppToolStreamAbsoluteAndIdleLimits(t *testing.T) {
	for _, tc := range []struct {
		name     string
		budgetMs int32
		first    time.Duration
		beats    int
		spacing  time.Duration
		want     time.Duration
		complete bool
	}{
		{"ordinary 90 seconds", 90000, 65, 0, 0, 60, false},
		{"ordinary 120 seconds", 120000, 65, 0, 0, 60, false},
		{"extended above two minutes", 120001, 65, 0, 0, 65, true},
		{"long reasoning", 300000, 131, 3, 23, 200, true},
		{"total even with tool progress", 300000, 135, 10, 25, 300, false},
		{"stalled tool", 300000, 125, 2, 45, 155, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := newTestService(nil)
			if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1", appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent("text.generate"))); err != nil {
				t.Fatal(err)
			}
			selected := selectedTextExecutionForTest(t, "tool-stream", "app.gguf")
			selected.ExactBindings[0].TemplateIdentity = capabilitydriver.LlamaVerifiedCohortIdentity("gemma4-e2b")
			selected.ExactBindings[0].Architecture = "gemma4"
			selected.ExactBindings[0].TokenizerFacts = capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4)
			svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
			input := validLocalAppTextTurnSpec()
			input.Tools = []*runtimev1.ToolSpec{localAppLookupTool(t)}
			input.ToolChoice = runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO
			svc.SetLocalTextExecutionHost(&localTextHostStub{streamFn: func(ctx context.Context, send func(localexecution.TextDelta) error) (localexecution.TextResult, error) {
				notify := textbehavior.ToolCallActivityObserverFromContext(ctx)
				if notify == nil {
					t.Fatal("missing assembler observer")
				}
				delay := tc.first * time.Second
				for i := 0; i <= tc.beats; i++ {
					select {
					case <-ctx.Done():
						return localexecution.TextResult{}, &localexecution.ExecutionError{Kind: localexecution.FailureCanceled, Err: ctx.Err()}
					case <-time.After(delay):
					}
					if err := notify(textbehavior.ToolCallActivity{CallID: "call_1", ToolName: "lookup", ArgumentsDeltaBytes: 1, AccumulatedBytes: i + 1}); err != nil {
						return localexecution.TextResult{}, err
					}
					delay = tc.spacing * time.Second
				}
				if err := send(localexecution.TextDelta{Text: "done"}); err != nil {
					return localexecution.TextResult{}, err
				}
				return localexecution.TextResult{Text: "done", FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}, nil
			}})
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				sink := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
				err := svc.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{Spec: input, TimeoutMs: tc.budgetMs}, sink)
				if got := time.Since(start); got != tc.want*time.Second {
					t.Fatalf("finished after %v, want %v, err=%v events=%v", got, tc.want*time.Second, err, sink.events)
				}
				if !tc.complete {
					if err != nil && reasonCodeFromStreamError(err) != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
						t.Fatalf("expected a timeout error, got %v", err)
					}
					if err == nil && (len(sink.events) != 1 || sink.events[0].GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT) {
						t.Fatalf("expected timeout, got %v", sink.events)
					}
					for _, ev := range sink.events {
						if ev.GetFailed() == nil {
							t.Fatalf("transient activity leaked %v", ev)
						}
					}
				} else if err != nil || len(sink.events) != 2 || sink.events[0].GetDelta().GetText() != "done" || sink.events[1].GetCompleted() == nil {
					t.Fatalf("stream %v err %v", sink.events, err)
				}
			})
		})
	}
}
