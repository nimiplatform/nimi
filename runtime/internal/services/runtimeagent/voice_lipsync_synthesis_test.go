package runtimeagent

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

func TestRuntimeAgentVoiceSynthesisContextSeparatesOuterIngressFromOwnerExecution(t *testing.T) {
	invalidated := make(chan struct{})
	transportDone := make(chan struct{})
	principal := protectedprincipal.NewDirectDesktopAccountProduct(
		&runtimev1.AccountProjection{AccountId: "owner-1", RealmEnvironmentId: "test"},
		1,
		invalidated,
		transportDone,
	)
	parent, parentCancel := context.WithCancel(protectedprincipal.With(context.Background(), principal))
	parent = accountservice.ContextWithAuthorizedLocalAppDecision(parent, accountservice.LocalAppCallerDecision{
		AppID: "outer-app", RegisteredAppSubject: "outer-subject", AccountID: "owner-1",
		Operation: accountservice.LocalAppOperationConversationVoiceRender, OperationCapability: "agent.local",
		LocalAgentID: "agent-1", SessionInvalidated: invalidated,
	})
	ctx := runtimeAgentVoiceSynthesisContext(parent, "voice-owner-app", "owner-1")
	if _, ok := protectedprincipal.AttachedToContext(ctx); ok {
		t.Fatal("Agent-private voice execution inherited the outer protected principal")
	}
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); !ok ||
		decision.AppID != "outer-app" || decision.RegisteredAppSubject != "outer-subject" ||
		decision.Operation != accountservice.LocalAppOperationConversationVoiceRender || decision.OperationCapability != "agent.local" ||
		decision.AccountID != "owner-1" || decision.LocalAgentID != "agent-1" || decision.SessionInvalidated != invalidated {
		t.Fatal("voice execution lost or rewrote the original work authorization")
	}
	if account, ok := executionintent.RuntimeAccountSubjectFromContext(ctx); !ok || account != "owner-1" {
		t.Fatal("voice execution lost the validated account owner")
	}
	incoming, _ := metadata.FromIncomingContext(ctx)
	if got := firstString(incoming.Get("x-nimi-app-id")); got != "voice-owner-app" {
		t.Fatalf("owner execution app = %q", got)
	}
	if identity := authn.IdentityFromContext(ctx); identity == nil || identity.SubjectUserID != "owner-1" {
		t.Fatalf("owner execution identity = %#v", identity)
	}
	parentCancel()
	select {
	case <-ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("owner execution context did not converge after caller cancellation")
	}
}

func TestUnavailableConversationVoiceSynthesizerDoesNotFabricateArtifact(t *testing.T) {
	out, err := (unavailableVoiceLipsyncSynthesizer{}).synthesize(voiceLipsyncSynthesisInput{
		TurnID: "turn-1", MessageID: "message-1", Text: "No provider is configured.",
	})
	if err != nil || out.AudioArtifactID != "" || out.AudioMimeType != "" || out.DurationMs != 0 {
		t.Fatalf("unavailable voice synthesis = (%+v, %v)", out, err)
	}
}

func TestAIBackedConversationVoiceSynthesizerProjectsArtifactWithoutMouthState(t *testing.T) {
	ai := &fakeVoiceLipsyncScenarioExecutor{
		jobID:         "job-voice-001",
		modelResolved: "speech/qwen3tts-ready",
		artifact: &runtimev1.ScenarioArtifact{
			ArtifactId: "artifact-provider-voice-001",
			MimeType:   "audio/wav",
			DurationMs: 1250,
		},
	}
	synth := newAIBackedVoiceLipsyncSynthesizer(ai, "speech/qwen3tts", runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL)
	decision := accountservice.LocalAppCallerDecision{AppID: "chat-app", AccountID: "voice-owner", RegisteredAppSubject: "registered-chat", LocalAgentID: "agent-provider-voice", Operation: accountservice.LocalAppOperationSendConversationTurn, SessionInvalidated: make(chan struct{})}
	bounded, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	parent := accountservice.ContextWithAuthorizedLocalAppDecision(bounded, decision)
	out, err := synth.synthesize(voiceLipsyncSynthesisInput{
		Context:               parent,
		OwnerUserID:           "voice-owner",
		TurnID:                "turn-provider-voice",
		MessageID:             "message-provider-voice",
		Text:                  "Provider speech owns the audio artifact.",
		DefaultVoiceReference: "preset_voice_id:zh_narrator",
		SpeechTargetRef:       publicChatTestLocalRuntimeTargetRef("local-runtime:speech/qwen3tts"),
		AgentID:               "agent-provider-voice",
	})
	if err != nil {
		t.Fatalf("synthesize: %v", err)
	}
	if ai.submitReq == nil || ai.submitReq.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE {
		t.Fatalf("speech request = %+v", ai.submitReq)
	}
	if ai.submitReq.GetHead().GetTimeoutMs() != 0 {
		t.Fatal("asynchronous voice submission must not carry the observer timeout")
	}
	expectedDeadline, _ := parent.Deadline()
	if deadline, ok := ai.submitCtx.Deadline(); !ok || !deadline.Equal(expectedDeadline) {
		t.Fatal("voice observation must retain its bounded context")
	}
	if executionApp, ok := accountservice.AgentVoiceJobExecutionApp(ai.submitCtx); !ok || executionApp != runtimeAgentVoiceSynthesisAppID {
		t.Fatal("Agent speech submission lost its private voice-only origin")
	}
	if captured, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ai.submitCtx); !ok || captured != decision {
		t.Fatal("Agent voice submission lost or widened the resolved Conversation authority")
	}
	if got := ai.submitReq.GetSpec().GetSpeechSynthesize().GetVoiceRef().GetPresetVoiceId(); got != "zh_narrator" {
		t.Fatalf("preset voice id = %q", got)
	}
	if out.AudioArtifactID != "artifact-provider-voice-001" || out.AudioMimeType != "audio/wav" || out.DurationMs != 1250 {
		t.Fatalf("voice artifact = %+v", out)
	}
	if out.VoiceRouteBinding == nil || out.VoiceRouteBinding.SynthesisMode != "provider_audio_artifact" {
		t.Fatalf("private route binding = %+v", out.VoiceRouteBinding)
	}
	intent, ok := executionintent.FromContext(ai.submitCtx)
	if !ok || !intent.IsLocal() || intent.CapabilityContract != "audio.synthesize" || intent.ConfigOwner.GetRuntimeLocalAgentSubsystem() == nil {
		t.Fatalf("private speech intent = %+v, ok=%v", intent, ok)
	}
}

func TestAIBackedConversationVoiceSynthesizerSkipsWithoutModel(t *testing.T) {
	ai := &fakeVoiceLipsyncScenarioExecutor{jobID: "job-unused"}
	synth := newAIBackedVoiceLipsyncSynthesizer(ai, " ", runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL)
	out, err := synth.synthesize(voiceLipsyncSynthesisInput{
		TurnID: "turn-fallback", MessageID: "message-fallback", Text: "No model.",
	})
	if err != nil || ai.submitReq != nil || strings.TrimSpace(out.AudioArtifactID) != "" {
		t.Fatalf("missing model synthesis = (%+v, %v), request=%+v", out, err, ai.submitReq)
	}
}

func TestVoiceJobStopsWithOriginatingMediaScope(t *testing.T) {
	for _, when := range []string{"before-submit", "during-submit", "polling", "completed", "failed"} {
		t.Run(when, func(t *testing.T) {
			decision := accountservice.LocalAppCallerDecision{
				AppID: "partner-app", AccountID: "account", RegisteredAppSubject: "partner-registration",
				LocalAgentID: "agent", Operation: accountservice.LocalAppOperationSendConversationTurn, SessionInvalidated: make(chan struct{}),
			}
			parent, cancel := context.WithCancel(accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), decision))
			defer cancel()
			ai := &fakeVoiceLipsyncScenarioExecutor{
				jobID: "admitted-voice", artifact: &runtimev1.ScenarioArtifact{ArtifactId: "voice-artifact", MimeType: "audio/wav"},
			}
			switch when {
			case "before-submit":
				cancel()
			case "during-submit":
				ai.duringSubmit = cancel
				ai.jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING
			case "polling":
				ai.duringPoll = cancel
				ai.jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING
			case "failed":
				ai.jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED
			}
			ai.onCancel = func(ctx context.Context, req *runtimev1.CancelScenarioJobRequest) {
				if ctx.Err() != nil || req.GetJobId() != ai.jobID || req.GetReason() == "" {
					t.Fatalf("cancel used wrong job, reason or cancelled context: %v, %v", req, ctx.Err())
				}
				if _, bounded := ctx.Deadline(); !bounded {
					t.Fatal("unbounded cleanup after cancellation")
				}
				if current, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); !ok || current != decision {
					t.Fatal("cancel lost the original Local App decision")
				}
				if app, ok := accountservice.AgentVoiceJobExecutionApp(ctx); !ok || app != runtimeAgentVoiceSynthesisAppID {
					t.Fatal("cancel lost the voice-only execution owner")
				}
			}
			synth := newAIBackedVoiceLipsyncSynthesizer(ai, "speech/test", runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL)
			out, err := synth.synthesize(voiceLipsyncSynthesisInput{
				Context: parent, TurnID: "turn-a", MessageID: "message-a", Text: "Short reply",
				DefaultVoiceReference: "preset_voice_id:chosen", OwnerUserID: "account", AgentID: "agent",
				SpeechTargetRef: publicChatTestLocalRuntimeTargetRef("local-runtime:speech/test"),
			})
			switch when {
			case "before-submit":
				if !errors.Is(err, context.Canceled) || ai.submitReq != nil || ai.cancels != 0 {
					t.Fatalf("cancelled request reached submission: %v, %v", ai.submitReq, err)
				}
			case "during-submit", "polling":
				if !errors.Is(err, context.Canceled) || ai.cancels != 1 || out.AudioArtifactID != "" {
					t.Fatalf("cancel requests=%d, output=%v, err=%v", ai.cancels, out, err)
				}
			case "completed", "failed":
				if ai.cancels != 0 || (when == "completed") != (err == nil && out.AudioArtifactID == "voice-artifact") {
					t.Fatalf("terminal job changed: %d cancellations, output=%v, err=%v", ai.cancels, out, err)
				}
			}
		})
	}
}

func TestVoiceSynthesisJobFailurePreservesTypedTerminalReason(t *testing.T) {
	ai := &fakeVoiceLipsyncScenarioExecutor{
		jobID:         "job-voice-load-failed",
		jobStatus:     runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
		jobReasonCode: runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED,
		jobReason:     "local execution model load failed",
	}
	synth := &aiBackedVoiceLipsyncSynthesizer{ai: ai, pollInterval: time.Millisecond}
	_, err := synth.waitVoiceSynthesisJob(context.Background(), ai.jobID)
	if err == nil {
		t.Fatal("expected failed voice synthesis Job")
	}
	if got := voiceProjectionTerminalReason(err, "VOICE_SYNTHESIS_FAILED"); got != "AI_LOCAL_EXECUTION_LOAD_FAILED" {
		t.Fatalf("voice terminal reason = %q", got)
	}
}

type fakeVoiceLipsyncScenarioExecutor struct {
	duringSubmit  func()
	duringPoll    func()
	onCancel      func(context.Context, *runtimev1.CancelScenarioJobRequest)
	cancels       int
	submitReq     *runtimev1.SubmitScenarioJobRequest
	streamReq     *runtimev1.StreamScenarioRequest
	streamEvents  []*runtimev1.StreamScenarioEvent
	streamErr     error
	submitCtx     context.Context
	streamCtx     context.Context
	jobID         string
	jobStatus     runtimev1.ScenarioJobStatus
	jobReasonCode runtimev1.ReasonCode
	jobReason     string
	modelResolved string
	artifact      *runtimev1.ScenarioArtifact
}

func (f *fakeVoiceLipsyncScenarioExecutor) SubmitScenarioJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest) (*runtimev1.SubmitScenarioJobResponse, error) {
	f.submitReq = req
	f.submitCtx = ctx
	if f.duringSubmit != nil {
		f.duringSubmit()
	}
	return &runtimev1.SubmitScenarioJobResponse{Job: &runtimev1.ScenarioJob{
		JobId: f.jobID, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		ModelResolved: f.modelResolved,
	}}, nil
}

func (f *fakeVoiceLipsyncScenarioExecutor) GetScenarioJob(context.Context, *runtimev1.GetScenarioJobRequest) (*runtimev1.GetScenarioJobResponse, error) {
	if f.duringPoll != nil {
		f.duringPoll()
	}
	state := f.jobStatus
	if state == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_UNSPECIFIED {
		state = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED
	}
	return &runtimev1.GetScenarioJobResponse{Job: &runtimev1.ScenarioJob{
		JobId: f.jobID, Status: state, ReasonCode: f.jobReasonCode,
		ReasonDetail: f.jobReason, ModelResolved: f.modelResolved,
	}}, nil
}

func (f *fakeVoiceLipsyncScenarioExecutor) CancelScenarioJob(ctx context.Context, req *runtimev1.CancelScenarioJobRequest) (*runtimev1.CancelScenarioJobResponse, error) {
	f.cancels++
	if f.onCancel != nil {
		f.onCancel(ctx, req)
	}
	return &runtimev1.CancelScenarioJobResponse{Job: &runtimev1.ScenarioJob{JobId: req.GetJobId(), Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED}}, nil
}

func (f *fakeVoiceLipsyncScenarioExecutor) GetScenarioArtifacts(context.Context, *runtimev1.GetScenarioArtifactsRequest) (*runtimev1.GetScenarioArtifactsResponse, error) {
	return &runtimev1.GetScenarioArtifactsResponse{JobId: f.jobID, Artifacts: []*runtimev1.ScenarioArtifact{f.artifact}}, nil
}

func (f *fakeVoiceLipsyncScenarioExecutor) StreamScenario(req *runtimev1.StreamScenarioRequest, stream grpc.ServerStreamingServer[runtimev1.StreamScenarioEvent]) error {
	f.streamReq = req
	f.streamCtx = stream.Context()
	for _, event := range f.streamEvents {
		if err := stream.Send(event); err != nil {
			return err
		}
	}
	return f.streamErr
}
