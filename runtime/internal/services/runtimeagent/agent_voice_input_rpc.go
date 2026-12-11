package runtimeagent

import (
	"context"
	"io"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

const (
	runtimeAgentVoiceInputAppID             = "runtime.agent.voice_input"
	maxRuntimeAgentVoiceInputBytes          = 6 * 1024 * 1024
	maxRuntimeAgentVoiceInputChunkBytes     = 4 << 20
	defaultLocalAgentVoiceTranscriptionWait = 15 * time.Minute
	defaultCloudAgentVoiceTranscriptionWait = 90 * time.Second
	defaultAgentVoiceTranscriptionPoll      = 50 * time.Millisecond
)

func runtimeAgentVoiceInputTooLargeError() error {
	retryable := false
	return grpcerr.WithReasonCodeOptions(codes.ResourceExhausted, runtimev1.ReasonCode_AI_AUDIO_INPUT_TOO_LARGE, grpcerr.ReasonOptions{
		Message:    "Recorded audio exceeds the 6 MiB voice-input limit.",
		ActionHint: "record_shorter_audio_input",
		Retryable:  &retryable,
	})
}

type agentVoiceTranscriptionScenarioExecutor interface {
	UploadArtifact(runtimev1.RuntimeAiService_UploadArtifactServer) error
	SubmitScenarioJob(context.Context, *runtimev1.SubmitScenarioJobRequest) (*runtimev1.SubmitScenarioJobResponse, error)
	GetScenarioJob(context.Context, *runtimev1.GetScenarioJobRequest) (*runtimev1.GetScenarioJobResponse, error)
	CancelScenarioJob(context.Context, *runtimev1.CancelScenarioJobRequest) (*runtimev1.CancelScenarioJobResponse, error)
	GetScenarioArtifacts(context.Context, *runtimev1.GetScenarioArtifactsRequest) (*runtimev1.GetScenarioArtifactsResponse, error)
}

type inProcessVoiceUploadArtifactStream struct {
	ctx   context.Context
	reqs  []*runtimev1.UploadArtifactRequest
	index int
	resp  *runtimev1.UploadArtifactResponse
}

func (s *inProcessVoiceUploadArtifactStream) Recv() (*runtimev1.UploadArtifactRequest, error) {
	if s.index >= len(s.reqs) {
		return nil, io.EOF
	}
	req := s.reqs[s.index]
	s.index++
	return req, nil
}

func (s *inProcessVoiceUploadArtifactStream) SendAndClose(resp *runtimev1.UploadArtifactResponse) error {
	s.resp = resp
	return nil
}

func (s *inProcessVoiceUploadArtifactStream) Context() context.Context       { return s.ctx }
func (s *inProcessVoiceUploadArtifactStream) SendHeader(_ metadata.MD) error { return nil }
func (s *inProcessVoiceUploadArtifactStream) SetHeader(_ metadata.MD) error  { return nil }
func (s *inProcessVoiceUploadArtifactStream) SetTrailer(_ metadata.MD)       {}
func (s *inProcessVoiceUploadArtifactStream) SendMsg(any) error              { return nil }
func (s *inProcessVoiceUploadArtifactStream) RecvMsg(any) error              { return nil }

func uploadAgentVoiceTranscriptionArtifact(
	ctx context.Context,
	executor agentVoiceTranscriptionScenarioExecutor,
	appID string,
	subjectUserID string,
	mimeType string,
	audioBytes []byte,
) (string, error) {
	reqs := make([]*runtimev1.UploadArtifactRequest, 0, 1+(len(audioBytes)+maxRuntimeAgentVoiceInputChunkBytes-1)/maxRuntimeAgentVoiceInputChunkBytes)
	reqs = append(reqs, &runtimev1.UploadArtifactRequest{
		Payload: &runtimev1.UploadArtifactRequest_Metadata{
			Metadata: &runtimev1.UploadArtifactMetadata{
				AppId:         appID,
				SubjectUserId: subjectUserID,
				MimeType:      mimeType,
			},
		},
	})
	var seq uint64
	for offset := 0; offset < len(audioBytes); offset += maxRuntimeAgentVoiceInputChunkBytes {
		end := offset + maxRuntimeAgentVoiceInputChunkBytes
		if end > len(audioBytes) {
			end = len(audioBytes)
		}
		reqs = append(reqs, &runtimev1.UploadArtifactRequest{
			Payload: &runtimev1.UploadArtifactRequest_Chunk{
				Chunk: &runtimev1.UploadArtifactChunk{
					Sequence: seq,
					Bytes:    append([]byte(nil), audioBytes[offset:end]...),
				},
			},
		})
		seq++
	}
	stream := &inProcessVoiceUploadArtifactStream{ctx: ctx, reqs: reqs}
	if err := executor.UploadArtifact(stream); err != nil {
		return "", err
	}
	artifactID := strings.TrimSpace(stream.resp.GetArtifact().GetArtifactId())
	if artifactID == "" {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return artifactID, nil
}

func (s *Service) SetAgentVoiceTranscriptionScenarioExecutor(executor agentVoiceTranscriptionScenarioExecutor) {
	if s == nil || s.isClosed() {
		return
	}
	s.voiceTranscription = executor
}

func (s *Service) HasAgentVoiceTranscriptionScenarioExecutor() bool {
	return s != nil && !s.isClosed() && s.voiceTranscription != nil
}

func (s *Service) TranscribeAgentVoiceInput(
	ctx context.Context,
	req *runtimev1.TranscribeAgentVoiceInputRequest,
) (*runtimev1.TranscribeAgentVoiceInputResponse, error) {
	if req != nil && len(req.GetAudioBytes()) > maxRuntimeAgentVoiceInputBytes {
		return nil, runtimeAgentVoiceInputTooLargeError()
	}
	if s == nil || s.isClosed() || s.voiceTranscription == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	agentID := strings.TrimSpace(req.GetAgentId())
	anchorID := strings.TrimSpace(req.GetConversationAnchorId())
	mimeType := strings.ToLower(strings.TrimSpace(req.GetMimeType()))
	requestID := strings.TrimSpace(req.GetRequestId())
	if agentID == "" || anchorID == "" || len(req.GetAudioBytes()) == 0 ||
		!strings.HasPrefix(mimeType, "audio/") || requestID == "" || len(requestID) > 256 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	protected, err := s.authorizeProtectedAccountAgent(ctx, req.GetContext(), agentID, runtimeAgentTurnWriteScope)
	if err != nil {
		return nil, err
	}
	if !protected {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	identity, err := localAgentIdentityFromContext(req.GetContext())
	if err != nil {
		return nil, err
	}
	if err := s.validateAgentVoiceInputAnchor(identity, anchorID); err != nil {
		return nil, err
	}
	return s.transcribeAgentVoiceInput(ctx, identity, anchorID, mimeType, requestID, "", req.GetAudioBytes())
}

func (s *Service) transcribeAgentVoiceInput(
	ctx context.Context,
	identity localAgentIdentity,
	anchorID string,
	mimeType string,
	requestID string,
	requestScope string,
	audioBytes []byte,
) (*runtimev1.TranscribeAgentVoiceInputResponse, error) {
	binding, err := s.resolveAgentVoiceInputBinding(ctx, identity)
	if err != nil {
		return nil, err
	}
	waitTimeout := agentVoiceTranscriptionWait(binding.RoutePolicy)
	operationDeadline := time.Now().Add(waitTimeout)

	waitCtx, cancel := context.WithDeadline(ctx, operationDeadline)
	defer cancel()
	waitCtx = withPublicChatExecutionIntent(waitCtx, binding, runtimeAgentAIConfigCapabilityAudioTranscribe)
	scenarioRequestID := requestID
	idempotencyKey := strings.Join([]string{"runtime-agent-voice-input", anchorID, requestID}, ":")
	if requestScope = strings.TrimSpace(requestScope); requestScope != "" {
		digest := sha256HexBytes([]byte(requestScope + "\x00" + anchorID + "\x00" + requestID))
		scenarioRequestID = "runtime-agent-voice-input-" + digest[:24]
		idempotencyKey = "runtime-agent-voice-input:" + digest
	}
	waitCtx = withLocalAgentAIObservation(waitCtx, identity.LocalAgentRef, "agent-voice-input", scenarioRequestID, false)
	inputAppID := runtimeAgentVoiceInputAppID
	if decision, protected := accountservice.AuthorizedLocalAppDecisionFromContext(waitCtx); protected {
		inputAppID = decision.AppID
	}
	artifactID, err := uploadAgentVoiceTranscriptionArtifact(
		waitCtx,
		s.voiceTranscription,
		inputAppID,
		identity.OwnerUserID,
		mimeType,
		audioBytes,
	)
	if err != nil {
		return nil, err
	}
	submit, err := s.voiceTranscription.SubmitScenarioJob(waitCtx, &runtimev1.SubmitScenarioJobRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         runtimeAgentVoiceInputAppID,
			SubjectUserId: identity.OwnerUserID,
		},
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		ExecutionMode:  runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		RequestId:      scenarioRequestID,
		IdempotencyKey: idempotencyKey,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{
			SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
				MimeType: mimeType,
				Inputs: []*runtimev1.MediaInputItem{{
					Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
					MediaKind: runtimev1.MediaKind_MEDIA_KIND_AUDIO,
					Ref: &runtimev1.MediaInputRef{
						Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: artifactID},
					},
				}},
			},
		}},
	})
	if err != nil {
		return nil, err
	}
	jobID := strings.TrimSpace(submit.GetJob().GetJobId())
	if jobID == "" {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	job, err := s.waitAgentVoiceTranscriptionJob(waitCtx, jobID)
	if err != nil {
		s.schedulePublishedAgentVoiceTranscriptionCleanup(waitCtx, operationDeadline, jobID)
		return nil, err
	}
	artifacts, err := s.voiceTranscription.GetScenarioArtifacts(waitCtx, &runtimev1.GetScenarioArtifactsRequest{JobId: jobID})
	if err != nil {
		s.schedulePublishedAgentVoiceTranscriptionCleanup(waitCtx, operationDeadline, jobID)
		return nil, err
	}
	text := strings.TrimSpace(artifacts.GetOutput().GetSpeechTranscribe().GetText())
	if text == "" || len([]byte(text)) > localAppConversationMaxTextBytes {
		s.schedulePublishedAgentVoiceTranscriptionCleanup(waitCtx, operationDeadline, jobID)
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	traceID := strings.TrimSpace(artifacts.GetTraceId())
	if traceID == "" {
		traceID = strings.TrimSpace(job.GetTraceId())
	}
	return &runtimev1.TranscribeAgentVoiceInputResponse{Text: text, JobId: jobID, TraceId: traceID}, nil
}

func (s *Service) schedulePublishedAgentVoiceTranscriptionCleanup(
	ownerCtx context.Context,
	operationDeadline time.Time,
	jobID string,
) {
	cleanupCtx, cancel := context.WithDeadline(context.WithoutCancel(ownerCtx), operationDeadline)
	lifetime := s.publicChatAsyncLifetime()
	stopLifetimeCancellation := context.AfterFunc(lifetime, cancel)
	if lifetime.Err() != nil {
		cancel()
	}
	if s.startPublicChatAsync(func() {
		defer stopLifetimeCancellation()
		defer cancel()
		s.cancelPublishedAgentVoiceTranscriptionJob(cleanupCtx, jobID)
	}) {
		return
	}
	stopLifetimeCancellation()
	cancel()
}

func (s *Service) cancelPublishedAgentVoiceTranscriptionJob(ctx context.Context, jobID string) {
	response, err := s.voiceTranscription.CancelScenarioJob(ctx, &runtimev1.CancelScenarioJobRequest{
		JobId:  jobID,
		Reason: "runtime_agent_voice_input_canceled",
	})
	if err == nil && isTerminalAgentVoiceTranscriptionJob(response.GetJob()) {
		return
	}
	// A running cancellation is not terminal until the Scenario worker has
	// released its execution lease and published the terminal Job snapshot.
	// Keep the owner-scoped Service observer while observing that state.
	_, _ = s.waitAgentVoiceTranscriptionJob(ctx, jobID)
}

func isTerminalAgentVoiceTranscriptionJob(job *runtimev1.ScenarioJob) bool {
	if job == nil {
		return false
	}
	switch job.GetStatus() {
	case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT:
		return true
	default:
		return false
	}
}

func agentVoiceTranscriptionWait(routePolicy runtimev1.RoutePolicy) time.Duration {
	if routePolicy == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL {
		return defaultLocalAgentVoiceTranscriptionWait
	}
	return defaultCloudAgentVoiceTranscriptionWait
}

func (s *Service) validateAgentVoiceInputAnchor(identity localAgentIdentity, anchorID string) error {
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()
	anchor := s.chatAnchors[strings.TrimSpace(anchorID)]
	if anchor == nil {
		return status.Error(codes.NotFound, "conversation anchor not found")
	}
	if !conversationAnchorIsResumable(anchor.Status) || anchor.AgentID != identity.LocalAgentRef ||
		anchor.LocalAgentRef != identity.LocalAgentRef || anchor.OwnerUserID != identity.OwnerUserID ||
		anchor.SubjectUserID != identity.OwnerUserID || anchor.RuntimeSourceRef != identity.RuntimeSourceRef {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return nil
}

func (s *Service) resolveAgentVoiceInputBinding(
	ctx context.Context,
	identity localAgentIdentity,
) (publicChatExecutionBinding, error) {
	bindings, accountNamespace, err := s.machineExecutionBindingsForAgent(
		ctx,
		identity.LocalAgentRef,
		runtimeAgentAIConfigCapabilityAudioTranscribe,
	)
	if err != nil {
		return publicChatExecutionBinding{}, err
	}
	if accountNamespace != identity.OwnerUserID {
		return publicChatExecutionBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	binding, ok := bindings[runtimeAgentAIConfigCapabilityAudioTranscribe]
	if !ok {
		return publicChatExecutionBinding{}, grpcerr.WithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AGENT_AI_CONFIG_CAPABILITY_MISMATCH,
		)
	}
	if validateRuntimePrivateExecutorBinding(runtimeAgentAIConfigCapabilityAudioTranscribe, binding) != nil {
		return publicChatExecutionBinding{}, unresolvedSharedAIConfigExecutionBindingError()
	}
	intent := executionintent.Clone(binding.ExecutionIntent)
	switch binding.RoutePolicy {
	case runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL:
		if !binding.LocalAIConfigIntent || binding.LocalExecution == nil || !intent.IsLocal() ||
			intent.CapabilityContract != runtimeAgentAIConfigCapabilityAudioTranscribe {
			return publicChatExecutionBinding{}, unresolvedSharedAIConfigExecutionBindingError()
		}
	case runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD:
		cloud := binding.TargetRef.GetCloud()
		if cloud == nil || !intent.IsAIConfigCloud() || intent.CapabilityContract != runtimeAgentAIConfigCapabilityAudioTranscribe ||
			intent.ModelID() != strings.TrimSpace(cloud.GetProviderModelId()) {
			return publicChatExecutionBinding{}, unresolvedSharedAIConfigExecutionBindingError()
		}
	default:
		return publicChatExecutionBinding{}, unresolvedSharedAIConfigExecutionBindingError()
	}
	return clonePublicChatExecutionBindings(publicChatExecutionBindings{
		runtimeAgentAIConfigCapabilityAudioTranscribe: binding,
	})[runtimeAgentAIConfigCapabilityAudioTranscribe], nil
}

func (s *Service) waitAgentVoiceTranscriptionJob(ctx context.Context, jobID string) (*runtimev1.ScenarioJob, error) {
	ticker := time.NewTicker(defaultAgentVoiceTranscriptionPoll)
	defer ticker.Stop()
	for {
		response, err := s.voiceTranscription.GetScenarioJob(ctx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			return nil, err
		}
		job := response.GetJob()
		switch job.GetStatus() {
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED:
			return job, nil
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT:
			reason := job.GetReasonCode()
			if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
				reason = runtimev1.ReasonCode_AI_OUTPUT_INVALID
			}
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, reason)
		}
		select {
		case <-ctx.Done():
			return nil, status.FromContextError(ctx.Err()).Err()
		case <-ticker.C:
		}
	}
}
