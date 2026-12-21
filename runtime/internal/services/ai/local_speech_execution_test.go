package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

type localSpeechHostStub struct {
	mu                     sync.Mutex
	synthesizePlan         capabilitydriver.SpeechSynthesizePlan
	transcribePlan         capabilitydriver.SpeechTranscribePlan
	voiceCreatePlan        *capabilitydriver.VoiceCreateInvocationPlan
	entered                chan struct{}
	release                chan struct{}
	beforeStartEntered     chan struct{}
	beforeStartRelease     chan struct{}
	cancelRelease          chan struct{}
	calls                  chan string
	synthesisResult        *localexecution.SpeechSynthesisResult
	synthesisResultFn      func(capabilitydriver.SpeechSynthesizePlan) (localexecution.SpeechSynthesisResult, error)
	transcriptionResultFn  func(capabilitydriver.SpeechTranscribePlan) (localexecution.SpeechTranscriptionResult, error)
	voiceCreateResult      *localexecution.VoiceCreateResult
	voiceCreateResultFn    func(*capabilitydriver.VoiceCreateInvocationPlan) (localexecution.VoiceCreateResult, error)
	voiceCreateResultCtxFn func(context.Context, *capabilitydriver.VoiceCreateInvocationPlan) (localexecution.VoiceCreateResult, error)
	preStartErr            error
}

func TestLocalSpeechVoiceInputFailsWithTypedReasonBeforeHostDispatch(t *testing.T) {
	err := localSpeechInvocationError(&capabilitydriver.InvocationError{
		Kind: capabilitydriver.InvocationFailureVoiceInput,
		Err:  errors.New("selected synthesis requires a compatible voice"),
	})
	if status.Code(err) != codes.InvalidArgument {
		t.Fatalf("voice input status = %s", status.Code(err))
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID {
		t.Fatalf("voice input reason = %v ok=%t err=%v", reason, ok, err)
	}
}

func localQwen3SpeechSpecForTest(text string) *runtimev1.SpeechSynthesizeScenarioSpec {
	return &runtimev1.SpeechSynthesizeScenarioSpec{
		Text: text,
		VoiceRef: &runtimev1.VoiceReference{
			Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF,
			Reference: &runtimev1.VoiceReference_ProviderVoiceRef{ProviderVoiceRef: "captured-test-voice-workflow-handle"},
		},
	}
}

func (host *localSpeechHostStub) ExecuteVoiceCreate(ctx context.Context, plan *capabilitydriver.VoiceCreateInvocationPlan, onStart localexecution.SpeechExecutionStartFunc) (localexecution.VoiceCreateResult, error) {
	if host.preStartErr != nil {
		return localexecution.VoiceCreateResult{}, host.preStartErr
	}
	if onStart != nil {
		if err := onStart(); err != nil {
			return localexecution.VoiceCreateResult{}, err
		}
	}
	host.mu.Lock()
	host.voiceCreatePlan = plan
	host.mu.Unlock()
	if host.voiceCreateResultCtxFn != nil {
		return host.voiceCreateResultCtxFn(ctx, plan)
	}
	if host.voiceCreateResultFn != nil {
		return host.voiceCreateResultFn(plan)
	}
	if host.voiceCreateResult != nil {
		return *host.voiceCreateResult, nil
	}
	return localexecution.VoiceCreateResult{ProviderVoiceRef: "local-voice-handle"}, nil
}

func (host *localSpeechHostStub) ExecuteSpeechSynthesis(ctx context.Context, plan capabilitydriver.SpeechSynthesizePlan, onStart localexecution.SpeechExecutionStartFunc) (localexecution.SpeechSynthesisResult, error) {
	if host.preStartErr != nil {
		return localexecution.SpeechSynthesisResult{}, host.preStartErr
	}
	closeOnce(host.beforeStartEntered)
	if host.beforeStartRelease != nil {
		select {
		case <-host.beforeStartRelease:
		case <-ctx.Done():
			return localexecution.SpeechSynthesisResult{}, &localexecution.ExecutionError{Kind: localexecution.FailureCanceled, Err: ctx.Err()}
		}
	}
	if onStart != nil {
		if err := onStart(); err != nil {
			return localexecution.SpeechSynthesisResult{}, err
		}
	}
	host.mu.Lock()
	host.synthesizePlan = plan
	host.mu.Unlock()
	if host.calls != nil {
		host.calls <- plan.Request().GetText()
	}
	closeOnce(host.entered)
	if host.release != nil {
		select {
		case <-host.release:
		case <-ctx.Done():
			if host.cancelRelease != nil {
				<-host.cancelRelease
			}
			return localexecution.SpeechSynthesisResult{}, &localexecution.ExecutionError{Kind: localexecution.FailureCanceled, Err: ctx.Err()}
		}
	}
	if host.synthesisResult != nil {
		return *host.synthesisResult, nil
	}
	if host.synthesisResultFn != nil {
		return host.synthesisResultFn(plan)
	}
	return localexecution.SpeechSynthesisResult{
		AudioBytes: []byte("RIFF-local-speech"),
		MIMEType:   "audio/wav",
		Usage:      &runtimev1.UsageStats{InputTokens: 1, OutputTokens: 2, ComputeMs: 3},
	}, nil
}

func TestLocalSpeechMaterializationFailureNeverPublishesRunning(t *testing.T) {
	svc := newTestService(nil)
	host := &localSpeechHostStub{preStartErr: &localexecution.ExecutionError{
		Kind: localexecution.FailureLoad,
		Err:  errors.New("exact speech ExecutionHost unavailable"),
	}}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-materialization-failure")})
	svc.SetLocalSpeechExecutionHost(host)
	ownerCtx := scenarioJobUserContext("app.local", "anonymous")
	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: localQwen3SpeechSpecForTest("materialization failure"),
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob: %v", err)
	}
	job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED {
		t.Fatalf("materialization failure status=%s", job.GetStatus())
	}
	svc.scenarioJobs.mu.RLock()
	record := svc.scenarioJobs.jobs[job.GetJobId()]
	events := append([]*runtimev1.ScenarioJobEvent(nil), record.events...)
	svc.scenarioJobs.mu.RUnlock()
	queued := false
	for _, event := range events {
		switch event.GetEventType() {
		case runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED:
			queued = true
		case runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING:
			t.Fatalf("materialization failure published RUNNING: %+v", events)
		}
	}
	if !queued {
		t.Fatalf("materialization failure omitted QUEUED: %+v", events)
	}
}

func TestLocalSpeechJobRejectsPublicTimeoutAboveServerMaximumBeforePublication(t *testing.T) {
	svc := newTestService(nil)
	host := &localSpeechHostStub{calls: make(chan string, 1)}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-timeout-admission")})
	svc.SetLocalSpeechExecutionHost(host)
	ownerCtx := scenarioJobUserContext("app.local", "anonymous")
	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "app.local",
			SubjectUserId: "anonymous",
			TimeoutMs:     int32((31 * time.Minute).Milliseconds()),
		},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: localQwen3SpeechSpecForTest("reject timeout"),
		}},
	})
	if response != nil {
		t.Fatalf("out-of-range timeout returned response: %+v", response)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED || statusCode(err) != codes.InvalidArgument {
		t.Fatalf("timeout error=%v code=%v reason=%v present=%v", err, statusCode(err), reason, ok)
	}
	svc.scenarioJobs.mu.RLock()
	jobCount := len(svc.scenarioJobs.jobs)
	svc.scenarioJobs.mu.RUnlock()
	if jobCount != 0 {
		t.Fatalf("out-of-range timeout published %d jobs", jobCount)
	}
	select {
	case call := <-host.calls:
		t.Fatalf("out-of-range timeout reached Host: %q", call)
	default:
	}
}

func TestLocalSpeechRunningCancelRetainsSchedulerLeaseUntilHostExits(t *testing.T) {
	svc := newTestService(nil)
	svc.scheduler = scheduler.New(scheduler.Config{GlobalConcurrency: 1, PerAppConcurrency: 1})
	host := &localSpeechHostStub{
		entered:       make(chan struct{}),
		release:       make(chan struct{}),
		cancelRelease: make(chan struct{}),
		calls:         make(chan string, 2),
	}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-running-cancel")})
	svc.SetLocalSpeechExecutionHost(host)
	ownerCtx := scenarioJobUserContext("app.local", "anonymous")
	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	submit := func(text string) *runtimev1.ScenarioJob {
		t.Helper()
		response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"},
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
				SpeechSynthesize: localQwen3SpeechSpecForTest(text),
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(%q): %v", text, err)
		}
		return response.GetJob()
	}

	first := submit("running")
	select {
	case got := <-host.calls:
		if got != "running" {
			t.Fatalf("first Host call=%q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("running job did not enter Host")
	}
	waitLocalSpeechJobStatus(t, svc, first.GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	if _, err := svc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: first.GetJobId(), Reason: "cancel running speech"}); err != nil {
		t.Fatalf("CancelScenarioJob: %v", err)
	}
	second := submit("replacement")
	waitLocalSpeechJobStatus(t, svc, second.GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED)
	select {
	case got := <-host.calls:
		t.Fatalf("replacement entered before canceled Host exited: %q", got)
	case <-time.After(100 * time.Millisecond):
	}
	if job, ok := svc.scenarioJobs.get(first.GetJobId()); !ok || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		t.Fatalf("running cancel failed to close publication: %+v", job)
	}

	assertScenarioJobWorkActive(t, svc.scenarioJobs, first.GetJobId())
	close(host.cancelRelease)
	waitScenarioJobWorkExit(t, svc.scenarioJobs, first.GetJobId())
	canceled := waitLocalSpeechJobTerminal(t, svc, first.GetJobId())
	if canceled.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		t.Fatalf("canceled job status=%s", canceled.GetStatus())
	}
	select {
	case got := <-host.calls:
		if got != "replacement" {
			t.Fatalf("replacement Host call=%q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("replacement did not enter after canceled Host exited")
	}
	close(host.release)
	completed := waitLocalSpeechJobTerminal(t, svc, second.GetJobId())
	if completed.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("replacement status=%s", completed.GetStatus())
	}
}

func TestLocalSpeechJobRemainsQueuedUntilSchedulerLeaseAndCancelsWithoutEnteringHost(t *testing.T) {
	svc := newTestService(nil)
	svc.scheduler = scheduler.New(scheduler.Config{GlobalConcurrency: 1, PerAppConcurrency: 1})
	host := &localSpeechHostStub{
		entered: make(chan struct{}),
		release: make(chan struct{}),
		calls:   make(chan string, 2),
	}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-scheduler")})
	svc.SetLocalSpeechExecutionHost(host)
	ownerCtx := scenarioJobUserContext("app.local", "anonymous")
	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	submit := func(text string, timeoutMS int32) *runtimev1.ScenarioJob {
		t.Helper()
		response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous", TimeoutMs: timeoutMS},
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
				SpeechSynthesize: localQwen3SpeechSpecForTest(text),
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(%q): %v", text, err)
		}
		return response.GetJob()
	}

	first := submit("first", 0)
	select {
	case got := <-host.calls:
		if got != "first" {
			t.Fatalf("first Host call = %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("first local speech job did not enter Host")
	}
	probeCtx, cancelProbe := context.WithTimeout(context.Background(), 50*time.Millisecond)
	probeRelease, _, probeErr := svc.scheduler.Acquire(probeCtx, "other.app")
	cancelProbe()
	if probeErr == nil {
		probeRelease()
		t.Fatal("scheduler lease was not held for the active speech Host execution")
	}
	if !errors.Is(probeErr, context.DeadlineExceeded) {
		t.Fatalf("scheduler probe error=%v", probeErr)
	}
	second := submit("second", 0)
	waitLocalSpeechJobStatus(t, svc, second.GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED)
	select {
	case got := <-host.calls:
		t.Fatalf("queued job entered Host before scheduler lease: %q", got)
	case <-time.After(100 * time.Millisecond):
	}

	if _, err := svc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{
		JobId:  second.GetJobId(),
		Reason: "cancel queued speech",
	}); err != nil {
		t.Fatalf("CancelScenarioJob: %v", err)
	}
	canceled := waitLocalSpeechJobTerminal(t, svc, second.GetJobId())
	if canceled.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		t.Fatalf("queued job status=%s", canceled.GetStatus())
	}
	select {
	case got := <-host.calls:
		t.Fatalf("canceled queued job entered Host: %q", got)
	default:
	}
	_, legacyErr := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous", TimeoutMs: 50},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: localQwen3SpeechSpecForTest("removed-timeout")}},
	})
	if reason, _ := grpcerr.ExtractReasonCode(legacyErr); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("removed timeout admission: %v", legacyErr)
	}
	select {
	case got := <-host.calls:
		t.Fatalf("rejected Job entered Host: %q", got)
	default:
	}

	close(host.release)
	completed := waitLocalSpeechJobTerminal(t, svc, first.GetJobId())
	if completed.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("first job status=%s", completed.GetStatus())
	}
}

func TestLocalSpeechSubmissionTurnsPreserveReservationOrderAndSkipCanceled(t *testing.T) {
	var order localSpeechSubmissionOrder
	first := order.reserve()
	second := order.reserve()
	third := order.reserve()

	type outcome struct {
		release func()
		err     error
	}
	thirdDone := make(chan outcome, 1)
	go func() {
		release, err := third.wait(context.Background())
		thirdDone <- outcome{release: release, err: err}
	}()
	secondCtx, cancelSecond := context.WithCancel(context.Background())
	secondDone := make(chan error, 1)
	go func() {
		_, err := second.wait(secondCtx)
		secondDone <- err
	}()

	firstRelease, err := first.wait(context.Background())
	if err != nil {
		t.Fatalf("first turn: %v", err)
	}
	cancelSecond()
	select {
	case err := <-secondDone:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("second turn cancellation=%v", err)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("canceled middle turn did not exit")
	}
	select {
	case result := <-thirdDone:
		if result.release != nil {
			result.release()
		}
		t.Fatalf("third turn overtook active first turn: %v", result.err)
	case <-time.After(100 * time.Millisecond):
	}

	firstRelease()
	select {
	case result := <-thirdDone:
		if result.err != nil {
			t.Fatalf("third turn: %v", result.err)
		}
		result.release()
	case <-time.After(2 * time.Second):
		t.Fatal("third turn did not advance after first release")
	}
}

type trackedSpeechBody struct {
	*bytes.Reader
	closed bool
}

func (body *trackedSpeechBody) Close() error {
	body.closed = true
	return nil
}

func (host *localSpeechHostStub) ExecuteSpeechTranscription(ctx context.Context, plan capabilitydriver.SpeechTranscribePlan, onStart localexecution.SpeechExecutionStartFunc) (localexecution.SpeechTranscriptionResult, error) {
	if host.preStartErr != nil {
		return localexecution.SpeechTranscriptionResult{}, host.preStartErr
	}
	if onStart != nil {
		if err := onStart(); err != nil {
			return localexecution.SpeechTranscriptionResult{}, err
		}
	}
	host.mu.Lock()
	host.transcribePlan = plan
	host.mu.Unlock()
	closeOnce(host.entered)
	if host.release != nil {
		select {
		case <-host.release:
		case <-ctx.Done():
			if host.cancelRelease != nil {
				<-host.cancelRelease
			}
			return localexecution.SpeechTranscriptionResult{}, &localexecution.ExecutionError{Kind: localexecution.FailureCanceled, Err: ctx.Err()}
		}
	}
	if host.transcriptionResultFn != nil {
		return host.transcriptionResultFn(plan)
	}
	return localexecution.SpeechTranscriptionResult{Transcript: &runtimev1.SpeechTranscript{Status: runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED, Text: "captured transcript"}, Usage: &runtimev1.UsageStats{InputTokens: 2, OutputTokens: 3, ComputeMs: 4}}, nil
}

func TestQwen3TTSAudioCppSpeechWAVValidationIsCapabilitySpecific(t *testing.T) {
	root := t.TempDir()
	validPath := filepath.Join(root, "valid.wav")
	plan := localQwen3TTSAudioCppPlanForTest(t, validPath)
	if err := writeLocalMusicTestWAV(validPath, 24000, 1, 1); err != nil {
		t.Fatal(err)
	}
	validated, err := validateLocalQwen3TTSAudioCppWAV(localexecution.SpeechSynthesisResult{StagingWAVPath: validPath}, plan)
	if err != nil || validated.SampleRate != 24000 || validated.Channels != 1 || validated.Bits != 16 {
		t.Fatalf("valid Qwen WAV=%+v err=%v", validated, err)
	}
	invalidPath := filepath.Join(root, "music-format.wav")
	invalidPlan := localQwen3TTSAudioCppPlanForTest(t, invalidPath)
	if err := writeLocalMusicTestWAV(invalidPath, 44100, 2, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := validateLocalQwen3TTSAudioCppWAV(localexecution.SpeechSynthesisResult{StagingWAVPath: invalidPath}, invalidPlan); err == nil {
		t.Fatal("Music WAV format was admitted by the Qwen Speech contract")
	}
}

func installQwen3TTSAudioCppForTest(t *testing.T, svc *Service) *localSpeechHostStub {
	t.Helper()
	svc.localSpeechStagingRoot = t.TempDir()
	selected := selectedQwen3TTSAudioCppExecutionForTest(t)
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
	host := &localSpeechHostStub{synthesisResultFn: func(plan capabilitydriver.SpeechSynthesizePlan) (localexecution.SpeechSynthesisResult, error) {
		exact, ok := plan.(*capabilitydriver.Qwen3TTSAudioCppInvocationPlan)
		if !ok {
			return localexecution.SpeechSynthesisResult{}, fmt.Errorf("unexpected plan %T", plan)
		}
		if err := writeLocalMusicTestWAV(exact.StagingWAVPath(), 24000, 1, 1); err != nil {
			return localexecution.SpeechSynthesisResult{}, err
		}
		return localexecution.SpeechSynthesisResult{StagingWAVPath: exact.StagingWAVPath(), SizeBytes: 48044, MIMEType: "audio/wav", ComputeMS: 17}, nil
	}}
	svc.SetLocalSpeechExecutionHost(host)
	return host
}

func TestQwen3TTSAudioCppScenarioJobUsesSpeechWaistAndRuntimeCustody(t *testing.T) {
	svc := newTestService(nil)
	host := installQwen3TTSAudioCppForTest(t, svc)
	ctx := executionintent.WithIntent(scenarioJobUserContext("app.local", "anonymous"), executionintent.Intent{CapabilityContract: capabilitydriver.AudioSynthesizeContract, LocalLoadoutRef: "test-loadout:audio.synthesize", Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL})
	response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{Head: &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Hello from the audio.cpp reference.", VoiceRef: &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: capabilitydriver.Qwen3TTSAudioCppPresetVoiceVivian}}, Language: "en", AudioFormat: "wav"}}}})
	if err != nil {
		t.Fatal(err)
	}
	job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.GetArtifacts()) != 1 {
		t.Fatalf("Qwen audio.cpp Job=%+v", job)
	}
	artifact := job.GetArtifacts()[0]
	if artifact.GetMimeType() != "audio/wav" || artifact.GetSampleRateHz() != 24000 || artifact.GetChannels() != 1 || artifact.GetDurationMs() != 1000 || artifact.GetSizeBytes() != 48044 || artifact.GetSha256() == "" || job.GetUsage().GetComputeMs() != 17 {
		t.Fatalf("Qwen audio.cpp artifact=%+v usage=%+v", artifact, job.GetUsage())
	}
	host.mu.Lock()
	captured, ok := host.synthesizePlan.(*capabilitydriver.Qwen3TTSAudioCppInvocationPlan)
	host.mu.Unlock()
	if !ok || captured.AudioCppSelectedSourceRecordID() != "selected-audio" || captured.CUDA13SelectedSourceRecordID() != "selected-cuda13" {
		t.Fatalf("captured Qwen audio.cpp plan=%+v", captured)
	}
	waitLocalSpeechStagingRemoval(t, captured.StagingWAVPath())
}

func TestGenericAudioCppTTSAndASRScenarioJobsUseCapturedPlans(t *testing.T) {
	t.Run("PocketTTS", func(t *testing.T) {
		svc := newTestService(nil)
		svc.localSpeechStagingRoot = t.TempDir()
		selected := selectedGenericAudioCppSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "pocket_tts")
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
		host := &localSpeechHostStub{synthesisResultFn: func(plan capabilitydriver.SpeechSynthesizePlan) (localexecution.SpeechSynthesisResult, error) {
			exact, ok := plan.(*capabilitydriver.AudioCppTTSSynthesizePlan)
			if !ok || exact.Family() != "pocket_tts" || !slices.Contains(exact.CLIArgs(), "alba") {
				return localexecution.SpeechSynthesisResult{}, fmt.Errorf("unexpected plan %T %+v", plan, plan)
			}
			if err := writeLocalMusicTestWAV(exact.StagingWAVPath(), 22050, 2, 1); err != nil {
				return localexecution.SpeechSynthesisResult{}, err
			}
			return localexecution.SpeechSynthesisResult{StagingWAVPath: exact.StagingWAVPath(), ComputeMS: 9}, nil
		}}
		svc.SetLocalSpeechExecutionHost(host)
		ctx := executionintent.WithIntent(scenarioJobUserContext("app.local", "anonymous"), executionintent.Intent{CapabilityContract: capabilitydriver.AudioSynthesizeContract, LocalLoadoutRef: "audio-cpp-pocket", Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL})
		response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{Head: &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Pocket synthesis", Language: "en", AudioFormat: "wav"}}}})
		if err != nil {
			t.Fatal(err)
		}
		job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
		if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.GetArtifacts()) != 1 || job.GetArtifacts()[0].GetSampleRateHz() != 22050 || job.GetArtifacts()[0].GetChannels() != 2 {
			t.Fatalf("Pocket Job=%+v", job)
		}
	})

	t.Run("Citrinet", func(t *testing.T) {
		svc := newTestService(nil)
		svc.localSpeechStagingRoot = t.TempDir()
		selected := selectedGenericAudioCppSpeechExecutionForTest(t, capabilitydriver.AudioTranscribeContract, "citrinet_asr")
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
		host := &localSpeechHostStub{transcriptionResultFn: func(plan capabilitydriver.SpeechTranscribePlan) (localexecution.SpeechTranscriptionResult, error) {
			exact, ok := plan.(*capabilitydriver.AudioCppASRTranscribePlan)
			if !ok {
				return localexecution.SpeechTranscriptionResult{}, fmt.Errorf("unexpected plan %T", plan)
			}
			// Write both staging files as the audio.cpp host would and leave them for the Job's deferred cleanup.
			if err := os.WriteFile(exact.StagingAudioPath(), exact.AudioBytes(), 0o600); err != nil {
				return localexecution.SpeechTranscriptionResult{}, err
			}
			if err := os.WriteFile(exact.StagingTextOutPath(), []byte("captured transcript"), 0o600); err != nil {
				return localexecution.SpeechTranscriptionResult{}, err
			}
			return localexecution.SpeechTranscriptionResult{Transcript: &runtimev1.SpeechTranscript{Status: runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED, Text: "captured transcript"}}, nil
		}}
		svc.SetLocalSpeechExecutionHost(host)
		wavPath := filepath.Join(t.TempDir(), "input.wav")
		if err := writeLocalMusicTestWAV(wavPath, 16000, 1, 1); err != nil {
			t.Fatal(err)
		}
		wav, err := os.ReadFile(wavPath)
		if err != nil {
			t.Fatal(err)
		}
		head := &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"}
		putImageArtifactRecordForTest(t, svc, "citrinet-audio-1", runtimeArtifactOwner(head), "audio/wav", wav)
		ctx := executionintent.WithIntent(scenarioJobUserContext("app.local", "anonymous"), executionintent.Intent{CapabilityContract: capabilitydriver.AudioTranscribeContract, LocalLoadoutRef: "audio-cpp-citrinet", Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL})
		response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Language: "en", ResponseFormat: "text", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "citrinet-audio-1")}}}}})
		if err != nil {
			t.Fatal(err)
		}
		job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
		host.mu.Lock()
		plan, ok := host.transcribePlan.(*capabilitydriver.AudioCppASRTranscribePlan)
		host.mu.Unlock()
		if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || job.GetTranscription().GetText() != "captured transcript" || !ok || plan.Family() != "citrinet_asr" {
			t.Fatalf("Citrinet Job=%+v plan=%+v", job, plan)
		}
		for _, path := range []string{plan.StagingAudioPath(), plan.StagingTextOutPath()} {
			waitLocalSpeechStagingRemoval(t, path)
		}
	})
}

func selectedGenericAudioCppSpeechExecutionForTest(t *testing.T, contract, family string) *localexecution.SelectedLocalExecution {
	t.Helper()
	var registration capabilitydriver.AudioCppSpeechRegistration
	for _, candidate := range capabilitydriver.AudioCppSpeechRegistrations() {
		if candidate.CapabilityContract == contract && candidate.Family == family {
			registration = candidate
			break
		}
	}
	driver, reason := capabilitydriver.NewProductionRegistry().Resolve(contract, registration.Identity)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		t.Fatalf("driver %s/%s reason=%v", contract, family, reason)
	}
	requirements, reason := driver.Interpret(capabilitydriver.InterpretInput{RecipeID: registration.RecipeID})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 {
		t.Fatalf("requirements=%+v reason=%v", requirements, reason)
	}
	root := t.TempDir()
	modelPath := filepath.Join(root, family+".gguf")
	if err := os.WriteFile(modelPath, []byte("GGUF"), 0o600); err != nil {
		t.Fatal(err)
	}
	audioRoot := filepath.Join(root, "audio-cpp")
	cudaRoot := filepath.Join(root, "cuda13")
	return &localexecution.SelectedLocalExecution{LoadoutID: "loadout-" + family, CapabilityContract: contract, DisplayName: registration.DisplayName, RecipeID: registration.RecipeID, RecipeRevision: "1", DriverIdentity: registration.Identity.Proto(), PortableConfig: &structpb.Struct{}, Requirements: requirements, ExactBindings: []localexecution.ExactBinding{{RequirementID: requirements[0].GetRequirementId(), RequirementRole: capabilitydriver.LocalCapabilityRequirementRoleMain, ModelAssetID: "model-" + family, AbsolutePath: modelPath, BundleDir: root, DeclaredFiles: []string{filepath.Base(modelPath)}, VerifiedContentID: "content-" + family, EntrySHA256: "entry-" + family}}, ExactDependencySources: []localexecution.ExactDependencySource{{DependencyFamily: "native-engine-package.audio-cpp", DependencyID: "audio.cpp.package", ConsumerScope: registration.ConsumerID, SelectedSourceRecordID: "selected-audio", CanonicalRoot: audioRoot, Version: "release-" + engine.AudioCppPackageVersion + "@" + engine.AudioCppPackageCommit, VerifiedArtifacts: []string{filepath.Join(audioRoot, "audiocpp_cli.exe")}}, {DependencyFamily: "accelerator.cuda.runtime", DependencyID: capabilitydriver.AudioCppCUDA13RuntimeDependencyID, ConsumerScope: registration.ConsumerID, SelectedSourceRecordID: "selected-cuda13", CanonicalRoot: cudaRoot, Version: "cuda_major=13"}}, Configured: true}
}

func localQwen3TTSAudioCppPlanForTest(t *testing.T, stagingPath string) *capabilitydriver.Qwen3TTSAudioCppInvocationPlan {
	t.Helper()
	root := t.TempDir()
	plan, err := (capabilitydriver.Qwen3TTSAudioCppDriver{}).PlanQwen3TTSAudioCppInvocation(capabilitydriver.Qwen3TTSAudioCppInvocationInput{LoadoutID: "loadout", RecipeID: capabilitydriver.Qwen3TTSAudioCppRecipeID, ExactBindings: []capabilitydriver.InvocationExactBinding{{RequirementID: capabilitydriver.Qwen3TTSAudioCppModelRequirementID, ModelAssetID: "model", AbsolutePath: filepath.Join(root, capabilitydriver.Qwen3TTSAudioCppModelRelativePath), BundleDir: root, DeclaredFiles: []string{capabilitydriver.Qwen3TTSAudioCppModelRelativePath}, VerifiedContentID: "sha256:" + strings.Repeat("3", 64), EntrySHA256: strings.Repeat("3", 64)}}, Package: capabilitydriver.AudioCppRuntimePackageInput{AudioCppPackageID: capabilitydriver.AudioCppWindowsCUDA13PackageID, AudioCppSelectedSourceRecordID: "package-source", AudioCppRoot: filepath.Join(root, "package"), AudioCppExecutablePath: filepath.Join(root, "package", "audiocpp_cli.exe"), CUDA13DependencyID: capabilitydriver.AudioCppCUDA13RuntimeDependencyID, CUDA13SelectedSourceRecordID: "cuda-source", CUDA13Root: filepath.Join(root, "cuda")}, Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello", VoiceRef: &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: capabilitydriver.Qwen3TTSAudioCppPresetVoiceVivian}}, Language: "en", AudioFormat: "wav"}, StagingWAVPath: stagingPath})
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

func selectedQwen3TTSAudioCppExecutionForTest(t *testing.T) *localexecution.SelectedLocalExecution {
	t.Helper()
	driver := capabilitydriver.Qwen3TTSAudioCppDriver{}
	requirements, reason := driver.Interpret(capabilitydriver.InterpretInput{RecipeID: capabilitydriver.Qwen3TTSAudioCppRecipeID})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 {
		t.Fatalf("Qwen audio.cpp requirements=%+v reason=%v", requirements, reason)
	}
	root := t.TempDir()
	modelPath := filepath.Join(root, capabilitydriver.Qwen3TTSAudioCppModelRelativePath)
	if err := os.MkdirAll(filepath.Dir(modelPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(modelPath, []byte("GGUF"), 0o600); err != nil {
		t.Fatal(err)
	}
	audioRoot := filepath.Join(root, "audio-cpp")
	cudaRoot := filepath.Join(root, "cuda13")
	return &localexecution.SelectedLocalExecution{LoadoutID: "loadout-qwen-audio-cpp", CapabilityContract: capabilitydriver.AudioSynthesizeContract, DisplayName: "Qwen3-TTS audio.cpp", RecipeID: capabilitydriver.Qwen3TTSAudioCppRecipeID, RecipeRevision: "1", DriverIdentity: (&capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3TTSAudioCppImplementationID, DriverID: capabilitydriver.Qwen3TTSAudioCppDriverID, DriverDialect: capabilitydriver.Qwen3TTSAudioCppDriverDialect}).Proto(), PortableConfig: &structpb.Struct{}, Requirements: requirements, ExactBindings: []localexecution.ExactBinding{{RequirementID: capabilitydriver.Qwen3TTSAudioCppModelRequirementID, RequirementRole: capabilitydriver.LocalCapabilityRequirementRoleMain, ModelAssetID: "model-qwen-audio-cpp", AbsolutePath: modelPath, BundleDir: root, DeclaredFiles: []string{capabilitydriver.Qwen3TTSAudioCppModelRelativePath}, VerifiedContentID: "sha256:" + strings.Repeat("3", 64), EntrySHA256: strings.Repeat("3", 64)}}, ExactDependencySources: []localexecution.ExactDependencySource{{DependencyFamily: "native-engine-package.audio-cpp", DependencyID: "audio.cpp.package", ConsumerScope: "audio.cpp.qwen3-tts", SelectedSourceRecordID: "selected-audio", CanonicalRoot: audioRoot, Version: "release-" + engine.AudioCppPackageVersion + "@" + engine.AudioCppPackageCommit, VerifiedArtifacts: []string{filepath.Join(audioRoot, "audiocpp_cli.exe")}}, {DependencyFamily: "accelerator.cuda.runtime", DependencyID: capabilitydriver.AudioCppCUDA13RuntimeDependencyID, ConsumerScope: "audio.cpp.qwen3-tts", SelectedSourceRecordID: "selected-cuda13", CanonicalRoot: cudaRoot, Version: "cuda_major=13"}}, Configured: true}
}

func TestLocalSpeechWithoutMachineSelectionFailsClosed(t *testing.T) {
	tests := []struct {
		name               string
		capabilityContract string
		scenarioType       runtimev1.ScenarioType
		spec               *runtimev1.ScenarioSpec
	}{
		{
			name:               "synthesize",
			capabilityContract: "audio.synthesize",
			scenarioType:       runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
			spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
				SpeechSynthesize: localQwen3SpeechSpecForTest("hello"),
			}},
		},
		{
			name:               "transcribe",
			capabilityContract: "audio.transcribe",
			scenarioType:       runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
			spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{
				SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
					MimeType: "audio/wav",
					Inputs:   []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "missing-selection-audio")},
				},
			}},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			svc := newTestService(nil)
			svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{err: grpcerr.WithReasonCode(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND,
			)})
			ctx := executionintent.WithIntent(context.Background(), executionintent.Intent{
				CapabilityContract: test.capabilityContract,
				LocalLoadoutRef:    "test-loadout:" + test.capabilityContract,
				Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
			})
			_, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
				Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"},
				ScenarioType:  test.scenarioType,
				ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
				Spec:          test.spec,
			})
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND {
				t.Fatalf("missing speech selection error=%v reason=%v ok=%v", err, reason, ok)
			}
		})
	}
}

func TestLocalSpeechJobsExecuteExactCapturedDriverPlans(t *testing.T) {
	tests := []struct {
		name               string
		capabilityContract string
		scenarioType       runtimev1.ScenarioType
		selected           func(*testing.T) *localexecution.SelectedLocalExecution
		spec               func() *runtimev1.ScenarioSpec
		assert             func(*testing.T, *Service, *localSpeechHostStub, *runtimev1.ScenarioJob)
	}{
		{
			name:               "synthesize",
			capabilityContract: capabilitydriver.AudioSynthesizeContract,
			scenarioType:       runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
			selected: func(t *testing.T) *localexecution.SelectedLocalExecution {
				return selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-tts")
			},
			spec: func() *runtimev1.ScenarioSpec {
				return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: localQwen3SpeechSpecForTest("hello")}}
			},
			assert: func(t *testing.T, svc *Service, host *localSpeechHostStub, job *runtimev1.ScenarioJob) {
				t.Helper()
				host.mu.Lock()
				plan := host.synthesizePlan
				host.mu.Unlock()
				if plan == nil || plan.ModelAssetID() != "speech-tts-model" || plan.Request().GetText() != "hello" {
					t.Fatalf("captured synthesis plan=%+v", plan)
				}
				if len(job.GetArtifacts()) != 1 || job.GetArtifacts()[0].GetMimeType() != "audio/wav" || len(job.GetArtifacts()[0].GetBytes()) != 0 || job.GetArtifacts()[0].GetUri() != "" {
					t.Fatalf("synthesis artifacts=%+v", job.GetArtifacts())
				}
				assertRuntimeArtifactBody(t, svc, job.GetArtifacts()[0].GetArtifactId(), "RIFF-local-speech")
			},
		},
		{
			name:               "transcribe",
			capabilityContract: capabilitydriver.AudioTranscribeContract,
			scenarioType:       runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
			selected: func(t *testing.T) *localexecution.SelectedLocalExecution {
				return selectedSpeechExecutionForTest(t, capabilitydriver.AudioTranscribeContract, "speech-stt")
			},
			spec: func() *runtimev1.ScenarioSpec {
				return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
					MimeType: "audio/wav",
					Inputs:   []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "stt-original-audio")},
				}}}
			},
			assert: func(t *testing.T, svc *Service, host *localSpeechHostStub, job *runtimev1.ScenarioJob) {
				t.Helper()
				host.mu.Lock()
				plan := host.transcribePlan
				host.mu.Unlock()
				if plan == nil || plan.ModelAssetID() != "speech-stt-model" || !reflect.DeepEqual(plan.AudioBytes(), []byte("original-audio")) {
					t.Fatalf("captured transcription plan=%+v", plan)
				}
				if len(job.GetArtifacts()) != 1 || job.GetArtifacts()[0].GetMimeType() != "text/plain; charset=utf-8" || len(job.GetArtifacts()[0].GetBytes()) != 0 || job.GetArtifacts()[0].GetUri() != "" {
					t.Fatalf("transcription artifacts=%+v", job.GetArtifacts())
				}
				if job.GetTranscription().GetText() != "captured transcript" {
					t.Fatalf("transcription text=%q", job.GetTranscription().GetText())
				}
				assertRuntimeArtifactBody(t, svc, job.GetArtifacts()[0].GetArtifactId(), "captured transcript")
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			svc := newTestService(nil)
			host := &localSpeechHostStub{entered: make(chan struct{}), release: make(chan struct{})}
			svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: test.selected(t)})
			svc.SetLocalSpeechExecutionHost(host)
			head := &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"}
			if test.scenarioType == runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE {
				putImageArtifactRecordForTest(t, svc, "stt-original-audio", runtimeArtifactOwner(head), "audio/wav", []byte("original-audio"))
			}
			ctx := executionintent.WithIntent(context.Background(), executionintent.Intent{
				CapabilityContract: test.capabilityContract,
				LocalLoadoutRef:    "test-loadout:" + test.capabilityContract,
				Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
			})
			spec := test.spec()
			response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
				Head:          head,
				ScenarioType:  test.scenarioType,
				ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
				Spec:          spec,
			})
			if err != nil {
				t.Fatalf("SubmitScenarioJob: %v", err)
			}
			if transcribe := spec.GetSpeechTranscribe(); transcribe != nil {
				transcribe.Inputs = []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "mutated")}
			}
			select {
			case <-host.entered:
			case <-time.After(2 * time.Second):
				t.Fatal("local speech Host was not entered")
			}
			close(host.release)
			job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
			if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || job.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL || job.GetModelResolved() == "" {
				t.Fatalf("local speech job=%+v", job)
			}
			test.assert(t, svc, host, job)
		})
	}
}

func TestLocalSpeechJobStreamsHostBodyIntoRuntimeCustody(t *testing.T) {
	payload := []byte("RIFF-streamed-local-speech")
	source := &trackedSpeechBody{Reader: bytes.NewReader(payload)}
	host := &localSpeechHostStub{synthesisResult: &localexecution.SpeechSynthesisResult{
		AudioBody: source,
		SizeBytes: int64(len(payload)),
		MIMEType:  "audio/wav",
		Usage:     &runtimev1.UsageStats{InputTokens: 1, OutputTokens: 2, ComputeMs: 3},
	}}
	svc := newTestService(nil)
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-streamed-custody")})
	svc.SetLocalSpeechExecutionHost(host)
	ctx := executionintent.WithIntent(context.Background(), executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	response, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: localQwen3SpeechSpecForTest("stream into custody"),
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob: %v", err)
	}
	job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.GetArtifacts()) != 1 {
		t.Fatalf("local speech job=%+v", job)
	}
	artifact := job.GetArtifacts()[0]
	if len(artifact.GetBytes()) != 0 || artifact.GetUri() != "" || artifact.GetSizeBytes() != int64(len(payload)) {
		t.Fatalf("streamed synthesis metadata=%+v", artifact)
	}
	if !source.closed {
		t.Fatal("Runtime custody did not close the accepted speech body")
	}
	assertRuntimeArtifactBody(t, svc, artifact.GetArtifactId(), string(payload))
}

func assertRuntimeArtifactBody(t *testing.T, svc *Service, artifactID string, want string) {
	t.Helper()
	source, ok := svc.runtimeArtifacts.Open(context.Background(), artifactID)
	if !ok {
		t.Fatalf("Runtime artifact %q is unavailable", artifactID)
	}
	payload, err := io.ReadAll(source.Body)
	closeErr := source.Body.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("read Runtime artifact %q: read=%v close=%v", artifactID, err, closeErr)
	}
	if string(payload) != want {
		t.Fatalf("Runtime artifact %q body=%q want=%q", artifactID, payload, want)
	}
}

func TestLocalSpeechSynthesisStreamUsesDeclaredSimulatedMode(t *testing.T) {
	svc := newTestService(nil)
	host := &localSpeechHostStub{}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-stream")})
	svc.SetLocalSpeechExecutionHost(host)
	ctx := executionintent.WithIntent(context.Background(), executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	stream := &mockScenarioEventStream{ctx: ctx}
	err := svc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: localQwen3SpeechSpecForTest("hello stream"),
		}},
	}, stream)
	if err != nil {
		t.Fatalf("StreamScenario: %v", err)
	}
	if len(stream.events) != 4 || stream.events[0].GetStarted().GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL ||
		stream.events[0].GetStarted().GetVoiceOutputMode() != runtimev1.VoiceOutputMode_VOICE_OUTPUT_MODE_SIMULATED_STREAM ||
		string(stream.events[1].GetDelta().GetArtifact().GetChunk()) != "RIFF-local-speech" ||
		!stream.events[3].GetCompleted().GetStreamSimulated() {
		t.Fatalf("local speech stream events=%+v", stream.events)
	}
	svc.scenarioJobs.mu.RLock()
	defer svc.scenarioJobs.mu.RUnlock()
	if len(svc.scenarioJobs.jobs) != 0 {
		t.Fatalf("local speech stream durable jobs = %d, want 0", len(svc.scenarioJobs.jobs))
	}
}

func TestLocalSpeechStartedSendFailurePersistsStreamBroken(t *testing.T) {
	svc := newTestService(nil)
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-stream-send-failure")})
	svc.SetLocalSpeechExecutionHost(&localSpeechHostStub{})
	ctx := executionintent.WithIntent(context.Background(), executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	sendErr := status.Error(codes.Unavailable, "stream transport closed")
	err := svc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: localQwen3SpeechSpecForTest("hello stream"),
		}},
	}, &mockScenarioEventStream{ctx: ctx, failSendAt: 1, sendErr: sendErr})
	if status.Code(err) != codes.Unavailable {
		t.Fatalf("stream error=%v", err)
	}
	svc.scenarioJobs.mu.RLock()
	defer svc.scenarioJobs.mu.RUnlock()
	if len(svc.scenarioJobs.jobs) != 0 {
		t.Fatalf("local speech stream Jobs=%d, want 0", len(svc.scenarioJobs.jobs))
	}
}

func TestLocalSpeechSynthesisStreamFirstPacketTimeoutStartsAfterHostLease(t *testing.T) {
	svc := newTestService(nil)
	svc.streamFirstPacketTimeout = 20 * time.Millisecond
	host := &localSpeechHostStub{
		beforeStartEntered: make(chan struct{}),
		beforeStartRelease: make(chan struct{}),
	}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, capabilitydriver.AudioSynthesizeContract, "speech-stream-queued")})
	svc.SetLocalSpeechExecutionHost(host)
	ctx := executionintent.WithIntent(context.Background(), executionintent.Intent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	stream := &mockScenarioEventStream{ctx: ctx}
	done := make(chan error, 1)
	go func() {
		done <- svc.StreamScenario(&runtimev1.StreamScenarioRequest{
			Head:          &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous", TimeoutMs: 1_000},
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
				SpeechSynthesize: localQwen3SpeechSpecForTest("queued stream"),
			}},
		}, stream)
	}()
	select {
	case <-host.beforeStartEntered:
	case <-time.After(time.Second):
		t.Fatal("stream did not reach the Host queue")
	}
	time.Sleep(3 * svc.streamFirstPacketTimeout)
	close(host.beforeStartRelease)
	if err := <-done; err != nil {
		t.Fatalf("StreamScenario after Host queue: %v", err)
	}
	if len(stream.events) != 4 || stream.events[1].GetDelta().GetArtifact() == nil || stream.events[3].GetCompleted() == nil {
		t.Fatalf("queued local speech stream events=%+v", stream.events)
	}
}

func selectedSpeechExecutionForTest(t *testing.T, contract string, configurationID string) *localexecution.SelectedLocalExecution {
	t.Helper()
	var driver capabilitydriver.Driver
	var identity capabilitydriver.Identity
	recipeID := fmt.Sprintf("recipe.%s.%s", contract, configurationID)
	switch contract {
	case capabilitydriver.AudioSynthesizeContract:
		driver = capabilitydriver.Qwen3TTSDriver{}
		identity = capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3TTSImplementationID, DriverID: capabilitydriver.Qwen3TTSDriverID, DriverDialect: capabilitydriver.Qwen3TTSDriverDialect}
		recipeID = capabilitydriver.Qwen3TTSBaseRecipeID
	case capabilitydriver.AudioTranscribeContract:
		driver = capabilitydriver.Qwen3ASRDriver{}
		identity = capabilitydriver.Identity{ImplementationID: capabilitydriver.Qwen3ASRImplementationID, DriverID: capabilitydriver.Qwen3ASRDriverID, DriverDialect: capabilitydriver.Qwen3ASRDriverDialect}
	case capabilitydriver.AudioSeparateContract:
		driver = capabilitydriver.DemucsDriver{}
		identity = capabilitydriver.Identity{ImplementationID: capabilitydriver.DemucsImplementationID, DriverID: capabilitydriver.DemucsDriverID, DriverDialect: capabilitydriver.DemucsDriverDialect}
	default:
		t.Fatalf("unsupported speech contract %q", contract)
	}
	requirements, reason := driver.Interpret(capabilitydriver.InterpretInput{})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 {
		t.Fatalf("speech Interpret reason=%v requirements=%+v", reason, requirements)
	}
	path := filepath.Join(t.TempDir(), "model.safetensors")
	payload := []byte(configurationID)
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	digestBytes := sha256.Sum256(payload)
	digest := hex.EncodeToString(digestBytes[:])
	options, err := structpb.NewStruct(map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	modelAssetID := fmt.Sprintf("%s-model", configurationID)
	return &localexecution.SelectedLocalExecution{
		LoadoutID:          configurationID,
		CapabilityContract: contract,
		DisplayName:        configurationID,
		RecipeID:           recipeID,
		RecipeRevision:     "7",
		DriverIdentity:     identity.Proto(),
		PortableConfig:     options,
		Requirements:       requirements,
		ExactBindings: []localexecution.ExactBinding{{
			RequirementID: requirements[0].GetRequirementId(), ModelAssetID: modelAssetID,
			AbsolutePath: path, VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
		}},
		Configured: true,
	}
}

func waitLocalSpeechJobTerminal(t *testing.T, svc *Service, jobID string) *runtimev1.ScenarioJob {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if job, ok := svc.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(job.GetStatus()) {
			return job
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("local speech job %s did not reach a terminal state", jobID)
	return nil
}

func waitLocalSpeechJobStatus(t *testing.T, svc *Service, jobID string, wanted runtimev1.ScenarioJobStatus) *runtimev1.ScenarioJob {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if job, ok := svc.scenarioJobs.get(jobID); ok {
			if job.GetStatus() == wanted {
				return job
			}
			if isTerminalScenarioJobStatus(job.GetStatus()) {
				t.Fatalf("local speech job %s reached %s before %s", jobID, job.GetStatus(), wanted)
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("local speech job %s did not reach %s", jobID, wanted)
	return nil
}

// A visible terminal Job precedes the executor's deferred staging removal.
func waitLocalSpeechStagingRemoval(t *testing.T, path string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		_, err := os.Stat(path)
		if os.IsNotExist(err) {
			return
		}
		if !time.Now().Before(deadline) {
			t.Fatalf("local speech staging %s remains: %v", path, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestAudioCppNonCUDAPackageAssemblyAndDynamicResolution(t *testing.T) {
	root := t.TempDir()
	audioRoot := filepath.Join(root, "audio-cpp-macos")
	exePath := filepath.Join(audioRoot, "audiocpp_cli")
	pkgID := resolveAudioCppDynamicPackageID(localexecution.ExactDependencySource{
		DependencyFamily:  "native-engine-package.audio-cpp",
		CanonicalRoot:     audioRoot,
		VerifiedArtifacts: []string{exePath},
	}, engine.AudioCppPackageVersion, false)
	if pkgID != capabilitydriver.AudioCppMacOSPackageID {
		t.Fatalf("macOS package_id = %q, want %q", pkgID, capabilitydriver.AudioCppMacOSPackageID)
	}
	if audioCppPackageUsesCUDA(pkgID) {
		t.Fatalf("macOS package %q unexpectedly requires CUDA", pkgID)
	}
	if !audioCppPackageUsesCUDA(capabilitydriver.AudioCppWindowsCUDA13PackageID) {
		t.Fatal("Windows CUDA13 package should require CUDA")
	}
}
