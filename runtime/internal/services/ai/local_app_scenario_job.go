package ai

import (
	"context"
	"math"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

const (
	maxLocalAppScenarioJobReasonBytes    = 1024
	maxLocalAppScenarioCancelReasonBytes = 512
	maxLocalAppScenarioReferenceURIBytes = 2048
	maxLocalAppScenarioVideoContentItems = 51
	maxLocalAppScenarioVideoContentText  = 8 * 1024
	maxLocalAppScenarioVoiceHintCount    = 8
	maxLocalAppScenarioVoiceHintBytes    = 64
	maxLocalAppScenarioVoiceNameBytes    = 256
	maxLocalAppScenarioTranscribePrompt  = 4 * 1024
	maxLocalAppScenarioInlineAudioBytes  = 32 * 1024 * 1024
)

// @nimi-authority: rule.nimi.runtime.ai-provider.r109
// SubmitLocalAppScenarioJob preserves the third-party Local App async Job
// contract while delegating route composition, scheduling, Driver mapping,
// metering, and execution to the Scenario Job owner. The App supplies a
// closed-set Job spec and can reference one of its own AIConfig records.
// Runtime derives the route, implementation, and target. Voice creation target model
// identity is derived from the committed AIConfig intent, never from the App.
func (s *Service) SubmitLocalAppScenarioJob(ctx context.Context, req *runtimev1.SubmitLocalAppScenarioJobRequest) (*runtimev1.SubmitLocalAppScenarioJobResponse, error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	decision, err := localAppScenarioDecision(ctx, accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	if err != nil {
		return nil, err
	}
	ownerSpec, scenarioType, err := validateLocalAppScenarioJobRequest(req)
	if err != nil {
		return nil, err
	}
	ctx, err = appConfigSelectionContext(ctx, req.GetSelection(), req.GetRoutePolicy())
	if err != nil {
		return nil, err
	}
	submission, err := captureLocalAppMusicSubmission(req)
	if err != nil {
		return nil, err
	}
	if submission != nil {
		release, err := s.scenarioJobs.claimScenarioAction(ctx, localAppJobOwnerFromContext(ctx), submission)
		if err != nil {
			return nil, localAppSubmissionError(err)
		}
		defer release()
		existing, err := s.scenarioJobs.getMusicSubmission(localAppJobOwnerFromContext(ctx), submission.ID, submission.RequestSHA256)
		if err != nil {
			return nil, localAppSubmissionError(err)
		}
		if existing != nil {
			job, err := projectLocalAppScenarioJob(existing)
			if err != nil {
				return nil, err
			}
			return &runtimev1.SubmitLocalAppScenarioJobResponse{Job: job}, nil
		}
		ctx = context.WithValue(ctx, localAppMusicSubmissionContextKey{}, submission)
	}
	ctx, releaseCapture, err := s.scenarioJobs.admitScenarioCapture(ctx)
	if err != nil {
		return nil, err
	}
	defer releaseCapture()
	head := localAppScenarioHead(decision)
	head.Selection = req.GetSelection()
	head.RoutePolicy = req.GetRoutePolicy()
	submitCtx := ctx
	if req.GetRoutePolicy() == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		capturedCtx, intent, err := s.resolveScenarioExecutionIntent(ctx, head, scenarioTargetCapability(scenarioType))
		if err != nil {
			return nil, err
		}
		if err := enforceLocalRouteRemoteInputPolicy(capturedCtx, intent, ownerSpec); err != nil {
			return nil, err
		}
		submitCtx = capturedCtx
	}
	if scenarioType == runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE {
		capturedCtx, intent, err := s.captureScenarioExecutionIntent(ctx, head, scenarioTargetCapability(scenarioType))
		if err != nil {
			return nil, err
		}
		submitCtx = capturedCtx
		if !intent.IsLocal() && intent.ModelID() == "" {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
	}
	result, err := s.SubmitScenarioJob(localAppOwnerCallContext(submitCtx, decision), &runtimev1.SubmitScenarioJobRequest{
		Head:          head,
		ScenarioType:  scenarioType,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec:          ownerSpec,
	})
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	job, err := projectLocalAppScenarioJob(result.GetJob())
	if err != nil {
		return nil, err
	}
	return &runtimev1.SubmitLocalAppScenarioJobResponse{Job: job}, nil
}

// GetLocalAppScenarioJob returns the trimmed Job projection for a Job owned by
// the calling App session owner; the Scenario Job owner enforces the exact
// owner match and cross-owner access fails closed.
func (s *Service) GetLocalAppScenarioJob(ctx context.Context, req *runtimev1.GetLocalAppScenarioJobRequest) (*runtimev1.GetLocalAppScenarioJobResponse, error) {
	decision, err := localAppScenarioDecision(ctx, accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	if err != nil {
		return nil, err
	}
	jobID, err := s.localAppScenarioJobSelector(ctx, req)
	if err != nil {
		return nil, err
	}
	result, err := s.getScenarioJob(localAppOwnerCallContext(ctx, decision), &runtimev1.GetScenarioJobRequest{JobId: jobID}, req.GetClientSubmissionId() == "")
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	job, err := projectLocalAppScenarioJob(result.GetJob())
	if err != nil {
		return nil, err
	}
	response := &runtimev1.GetLocalAppScenarioJobResponse{Job: job}
	if result.GetObservationIssue() != nil {
		response.ObservationIssue = proto.Clone(result.GetObservationIssue()).(*runtimev1.ScenarioJobObservationIssue)
	}
	switch res := result.GetResult().(type) {
	case *runtimev1.GetScenarioJobResponse_DocumentLayout:
		if res.DocumentLayout != nil {
			response.Result = &runtimev1.GetLocalAppScenarioJobResponse_DocumentLayout{DocumentLayout: res.DocumentLayout}
		}
	case *runtimev1.GetScenarioJobResponse_DocumentOcr:
		if res.DocumentOcr != nil {
			response.Result = &runtimev1.GetLocalAppScenarioJobResponse_DocumentOcr{DocumentOcr: res.DocumentOcr}
		}
	case *runtimev1.GetScenarioJobResponse_VisionLocate:
		if res.VisionLocate != nil {
			response.Result = &runtimev1.GetLocalAppScenarioJobResponse_VisionLocate{VisionLocate: cloneVisionLocateResult(res.VisionLocate)}
		}
	case *runtimev1.GetScenarioJobResponse_VoiceCreate:
		if res.VoiceCreate != nil {
			asset, err := projectLocalAppVoiceAsset(res.VoiceCreate.GetAsset())
			if err != nil || asset.GetStatus() != runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_ACTIVE ||
				res.VoiceCreate.GetVoiceReference().GetKind() != runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET ||
				res.VoiceCreate.GetVoiceReference().GetVoiceAssetId() != asset.GetVoiceAssetId() {
				return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
			}
			response.Result = &runtimev1.GetLocalAppScenarioJobResponse_VoiceCreate{
				VoiceCreate: &runtimev1.LocalAppVoiceCreateJobResult{
					Asset:          asset,
					VoiceReference: voiceAssetReference(asset.GetVoiceAssetId()),
				},
			}
		}
	}
	return response, nil
}

// CancelLocalAppScenarioJob requests cancellation of a Job owned by the
// calling App session owner through the Scenario Job owner cancel path.
func (s *Service) CancelLocalAppScenarioJob(ctx context.Context, req *runtimev1.CancelLocalAppScenarioJobRequest) (*runtimev1.CancelLocalAppScenarioJobResponse, error) {
	decision, err := localAppScenarioDecision(ctx, accountservice.LocalAppOperationScenarioJobCancel, localappop.AppOperationIDScenarioJobCancel)
	if err != nil {
		return nil, err
	}
	jobID, err := validateLocalAppScenarioJobID(req.GetJobId())
	if err != nil {
		return nil, err
	}
	if !localAppOptionalExactText(req.GetReason(), maxLocalAppScenarioCancelReasonBytes) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	result, err := s.CancelScenarioJob(localAppOwnerCallContext(ctx, decision), &runtimev1.CancelScenarioJobRequest{JobId: jobID, Reason: req.GetReason()})
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	job, err := projectLocalAppScenarioJob(result.GetJob())
	if err != nil {
		return nil, err
	}
	return &runtimev1.CancelLocalAppScenarioJobResponse{Job: job}, nil
}

// SubscribeLocalAppScenarioJobEvents streams trimmed Job projections for a Job
// owned by the calling App session owner until the terminal event; backpressure
// and replay stay with the Scenario Job owner subscription.
func (s *Service) SubscribeLocalAppScenarioJobEvents(req *runtimev1.SubscribeLocalAppScenarioJobEventsRequest, stream grpc.ServerStreamingServer[runtimev1.LocalAppScenarioJobEvent]) error {
	decision, err := localAppScenarioDecision(stream.Context(), accountservice.LocalAppOperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe)
	if err != nil {
		return err
	}
	jobID, err := validateLocalAppScenarioJobID(req.GetJobId())
	if err != nil {
		return err
	}
	bridge := &localAppScenarioJobEventBridge{
		ServerStreamingServer: stream,
		ctx:                   localAppOwnerCallContext(stream.Context(), decision),
	}
	return s.SubscribeScenarioJobEvents(&runtimev1.SubscribeScenarioJobEventsRequest{JobId: jobID}, bridge)
}

// localAppScenarioJobEventBridge adapts the owner ScenarioJobEvent stream to
// the trimmed Local App event stream. Context carries the session-derived
// owner identity so the owner subscription authorizes the exact owner match.
type localAppScenarioJobEventBridge struct {
	grpc.ServerStreamingServer[runtimev1.LocalAppScenarioJobEvent]
	ctx context.Context
}

func (b *localAppScenarioJobEventBridge) Context() context.Context { return b.ctx }

func (b *localAppScenarioJobEventBridge) Send(event *runtimev1.ScenarioJobEvent) error {
	projected, err := projectLocalAppScenarioJobEvent(event)
	if err != nil {
		return err
	}
	return b.ServerStreamingServer.Send(projected)
}

func validateLocalAppScenarioJobID(jobID string) (string, error) {
	if !localAppBoundedIdentifier(jobID) {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	return jobID, nil
}

// projectLocalAppScenarioJob trims an owner ScenarioJob to the Local App
// projection: status, progress, typed reason, artifact summaries, and trace
// correlation only. Head, route, model, provider, usage, label, and extension
// fields never cross this boundary; unexpected owner shapes fail closed.
func projectLocalAppScenarioJob(job *runtimev1.ScenarioJob) (*runtimev1.LocalAppScenarioJob, error) {
	if err := validateMusicTranscriptionResult(job); err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if err := validateVoiceConvertResult(job); err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if err := validateMusicGenerationResult(job); err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	invalid := func() (*runtimev1.LocalAppScenarioJob, error) {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if job == nil || !localAppBoundedIdentifier(job.GetJobId()) {
		return invalid()
	}
	switch job.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP,
		runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP,
		runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT,
		runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM,
		runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT,
		runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
	default:
		return invalid()
	}
	if job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_UNSPECIFIED {
		return invalid()
	}
	if job.GetProgressPercent() < 0 || job.GetProgressPercent() > 100 ||
		job.GetProgressCurrentStep() < 0 || job.GetProgressTotalSteps() < 0 {
		return invalid()
	}
	if !localAppOptionalExactText(job.GetReasonDetail(), maxLocalAppScenarioJobReasonBytes) {
		return invalid()
	}
	if !localAppOptionalExactText(job.GetTraceId(), maxLocalAppTraceIDBytes) {
		return invalid()
	}
	if err := validateFaceAnalysisArtifacts(job); err != nil {
		return invalid()
	}
	var hands *runtimev1.HandLandmarksResult
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		observed := job.GetHandLandmarks()
		if len(job.Artifacts) != 0 || validateHandResult(observed, observed.GetImageArtifactId(), observed.GetWidth(), observed.GetHeight()) != nil {
			return invalid()
		}
		hands = proto.Clone(observed).(*runtimev1.HandLandmarksResult)
	} else if job.GetHandLandmarks() != nil {
		return invalid()
	}
	var transcription *runtimev1.SpeechTranscript
	var separation *runtimev1.AudioSeparation
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		if localexecution.ValidateAudioSeparation(job.GetAudioSeparation(), job.GetArtifacts()) != nil {
			return invalid()
		}
		separation = proto.Clone(job.GetAudioSeparation()).(*runtimev1.AudioSeparation)
	} else if job.GetAudioSeparation() != nil {
		return invalid()
	}
	if job.GetTranscription() != nil {
		if job.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED ||
			localexecution.ValidateSpeechTranscript(job.GetTranscription(), false) != nil ||
			!localAppOptionalExactText(job.GetTranscription().GetText(), maxLocalAppTranscriptionTextBytes) {
			return invalid()
		}
		transcription = proto.Clone(job.GetTranscription()).(*runtimev1.SpeechTranscript)
	}
	var artifacts []*runtimev1.LocalAppScenarioArtifact
	if len(job.GetArtifacts()) > 0 {
		sources := job.GetArtifacts()
		if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE {
			sources = nil
			for _, artifact := range job.GetArtifacts() {
				if artifact.GetMimeType() == nimillm.WorldBundleMIME {
					sources = append(sources, artifact)
				}
			}
		}
		projected, err := projectLocalAppScenarioArtifacts(sources)
		if err != nil {
			return nil, err
		}
		artifacts = projected
	}
	var interruption *runtimev1.ExecutionInterruption
	if job.GetReasonCode() == runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
		if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
			job.GetInterruption().GetCause() != runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART ||
			(job.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_CALLER_MAY_RESUBMIT && job.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN) {
			return invalid()
		}
		interruption, _ = proto.Clone(job.GetInterruption()).(*runtimev1.ExecutionInterruption)
	} else if job.GetInterruption() != nil {
		return invalid()
	}
	var videoSummary *runtimev1.VideoFaceSwapSummary
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		if err := localexecution.ValidateVideoFaceSwapSummary(job.GetVideoFaceSwapSummary()); err != nil {
			return invalid()
		}
		videoSummary = proto.Clone(job.VideoFaceSwapSummary).(*runtimev1.VideoFaceSwapSummary)
	} else if job.GetVideoFaceSwapSummary() != nil {
		return invalid()
	}
	var annotation *runtimev1.TextAnnotationResult
	var speakerEmbedding *runtimev1.AudioSpeakerEmbedResult
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		result := job.GetSpeakerEmbedding()
		if err := localexecution.ValidateSpeakerEmbeddingResult(result, len(result.GetVector().GetValues()), true); err != nil {
			return invalid()
		}
		speakerEmbedding = cloneAudioSpeakerEmbedResult(result)
	} else if job.GetSpeakerEmbedding() != nil {
		return invalid()
	}
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		if job.GetTextAnnotation() == nil {
			return invalid()
		}
		annotation = cloneTextAnnotationResult(job.GetTextAnnotation())
		spec := &runtimev1.TextAnnotateScenarioSpec{}
		for _, doc := range annotation.Documents {
			if doc == nil {
				return invalid()
			}
			spec.Language = doc.Language
			spec.Texts = append(spec.Texts, doc.Text)
		}
		if err := localexecution.ValidateTextAnnotationResult(annotation, spec); err != nil {
			return invalid()
		}
	} else if job.GetTextAnnotation() != nil {
		return invalid()
	}
	return &runtimev1.LocalAppScenarioJob{
		TextAnnotation:       annotation,
		HandLandmarks:        hands,
		FaceTrackSummary:     proto.CloneOf(job.GetFaceTrackSummary()),
		SpeakerEmbedding:     speakerEmbedding,
		VideoFaceSwapSummary: videoSummary,
		JobId:                job.GetJobId(),
		ScenarioType:         job.GetScenarioType(),
		Status:               job.GetStatus(),
		SubmissionOutcome:    job.GetSubmissionOutcome(),
		StopOutcome:          job.GetStopOutcome(),
		ProgressPercent:      job.GetProgressPercent(),
		ProgressCurrentStep:  job.GetProgressCurrentStep(),
		ProgressTotalSteps:   job.GetProgressTotalSteps(),
		ReasonCode:           job.GetReasonCode(),
		ReasonDetail:         job.GetReasonDetail(),
		Artifacts:            artifacts,
		TraceId:              job.GetTraceId(),
		CreatedAt:            job.GetCreatedAt(),
		UpdatedAt:            job.GetUpdatedAt(),
		RecoveryExpiresAt:    job.GetRecoveryExpiresAt(),
		MusicGeneration:      cloneMusicGeneration(job.GetMusicGeneration()),
		MusicTranscription:   cloneMusicTranscription(job.GetMusicTranscription()),
		VoiceConversion:      cloneVoiceConversion(job.GetVoiceConversion()),
		Transcription:        transcription,
		AudioSeparation:      separation,
		Interruption:         interruption,
		Diagnostic:           cloneExecutionDiagnostic(job.GetDiagnostic()),
	}, nil
}

func projectLocalAppScenarioJobEvent(event *runtimev1.ScenarioJobEvent) (*runtimev1.LocalAppScenarioJobEvent, error) {
	if event == nil || event.GetEventType() == runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TYPE_UNSPECIFIED {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if !localAppOptionalExactText(event.GetTraceId(), maxLocalAppTraceIDBytes) {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	job, err := projectLocalAppScenarioJob(event.GetJob())
	if err != nil {
		return nil, err
	}
	return &runtimev1.LocalAppScenarioJobEvent{
		EventType: event.GetEventType(),
		Sequence:  event.GetSequence(),
		TraceId:   event.GetTraceId(),
		Timestamp: event.GetTimestamp(),
		Job:       job,
	}, nil
}

// projectLocalAppVoiceAsset trims an owner VoiceAsset to the Local App catalog
// projection. Provider, model, provider voice ref, owner identity, and
// free-form metadata fields never cross this boundary.
func projectLocalAppVoiceAsset(asset *runtimev1.VoiceAsset) (*runtimev1.LocalAppVoiceAsset, error) {
	invalid := func() (*runtimev1.LocalAppVoiceAsset, error) {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if asset == nil || !localAppBoundedIdentifier(asset.GetVoiceAssetId()) {
		return invalid()
	}
	switch asset.GetCreationSource() {
	case runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_REFERENCE_AUDIO,
		runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_TEXT_DESCRIPTION:
	default:
		return invalid()
	}
	if asset.GetStatus() == runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_UNSPECIFIED {
		return invalid()
	}
	return &runtimev1.LocalAppVoiceAsset{
		VoiceAssetId:   asset.GetVoiceAssetId(),
		CreationSource: asset.GetCreationSource(),
		Status:         asset.GetStatus(),
		CreatedAt:      asset.GetCreatedAt(),
		UpdatedAt:      asset.GetUpdatedAt(),
		ExpiresAt:      asset.GetExpiresAt(),
	}, nil
}

func validateLocalAppScenarioJobRequest(req *runtimev1.SubmitLocalAppScenarioJobRequest) (*runtimev1.ScenarioSpec, runtimev1.ScenarioType, error) {
	if req == nil || req.GetSpec() == nil {
		return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	switch spec := req.GetSpec().(type) {
	case *runtimev1.SubmitLocalAppScenarioJobRequest_AudioSpeakerEmbed:
		input := spec.AudioSpeakerEmbed
		if input == nil || len(input.GetInputs()) != 1 || !localAppOptionalExactText(input.GetMimeType(), 128) {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if err := validateLocalAppMediaInputItems(input.GetInputs(), 1, false); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_AudioSpeakerEmbed{AudioSpeakerEmbed: proto.Clone(input).(*runtimev1.AudioSpeakerEmbedScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VideoFaceSwap:
		if err := validateVideoFaceSwapSpec(spec.VideoFaceSwap); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoFaceSwap{VideoFaceSwap: proto.Clone(spec.VideoFaceSwap).(*runtimev1.VideoFaceSwapScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_ImageFaceSwap:
		if err := validateImageFaceSwapSpec(spec.ImageFaceSwap); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageFaceSwap{ImageFaceSwap: proto.Clone(spec.ImageFaceSwap).(*runtimev1.ImageFaceSwapScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_ImageUpscale:
		if err := validateMediaUpscaleSpec(spec.ImageUpscale, runtimev1.MediaKind_MEDIA_KIND_IMAGE); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageUpscale{ImageUpscale: proto.Clone(spec.ImageUpscale).(*runtimev1.MediaUpscaleScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VideoUpscale:
		if err := validateVideoUpscaleSpec(spec.VideoUpscale); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoUpscale{VideoUpscale: proto.Clone(spec.VideoUpscale).(*runtimev1.MediaUpscaleScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_DocumentLayout:
		result := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentLayout{DocumentLayout: spec.DocumentLayout}}
		return result, runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT, validateDocumentSpec(result)
	case *runtimev1.SubmitLocalAppScenarioJobRequest_DocumentOcr:
		result := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentOcr{DocumentOcr: spec.DocumentOcr}}
		return result, runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR, validateDocumentSpec(result)
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VisionHandLandmarks:
		if err := validateImageAnalysisSpec(spec.VisionHandLandmarks, nil); err != nil {
			return nil, 0, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VisionHandLandmarks{VisionHandLandmarks: proto.Clone(spec.VisionHandLandmarks).(*runtimev1.HandLandmarksScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VisionFaceTrack:
		if err := validateFaceTrackSpec(spec.VisionFaceTrack); err != nil {
			return nil, 0, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VisionFaceTrack{VisionFaceTrack: proto.CloneOf(spec.VisionFaceTrack)}}, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VisionHeadReconstruct:
		if err := validateHeadReconstructSpec(spec.VisionHeadReconstruct); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VisionHeadReconstruct{VisionHeadReconstruct: proto.CloneOf(spec.VisionHeadReconstruct)}}, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_ImageNormalMap:
		if err := validateImageAnalysisSpec(nil, spec.ImageNormalMap); err != nil {
			return nil, 0, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageNormalMap{ImageNormalMap: proto.Clone(spec.ImageNormalMap).(*runtimev1.NormalMapScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VisionLocate:
		if err := validateVisionLocateSpec(spec.VisionLocate); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VisionLocate{VisionLocate: cloneVisionLocateSpec(spec.VisionLocate)}}, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_TextAnnotate:
		if err := validateTextAnnotationSpec(spec.TextAnnotate); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextAnnotate{TextAnnotate: cloneTextAnnotationSpec(spec.TextAnnotate)}}, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VideoPortraitAnimate:
		mapped := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoPortraitAnimate{VideoPortraitAnimate: spec.VideoPortraitAnimate}}
		return mapped, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, validateVisualJobSpec(runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, mapped)
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VideoTransform:
		mapped := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoTransform{VideoTransform: spec.VideoTransform}}
		return mapped, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM, validateVisualJobSpec(runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM, mapped)
	case *runtimev1.SubmitLocalAppScenarioJobRequest_SoundEffectGenerate:
		if err := validateSoundEffectSpec(spec.SoundEffectGenerate); err != nil {
			return nil, 0, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SoundEffectGenerate{SoundEffectGenerate: spec.SoundEffectGenerate}}, runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_WorldGenerate:
		world := spec.WorldGenerate
		if world == nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		// Protected boundary redline: reject disallowed World fields (tags, seed,
		// or any non-owned / HTTPS source).
		if len(world.GetTags()) > 0 || world.GetSeed() != 0 {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if !localAppOptionalExactText(world.GetTextPrompt(), maxLocalAppScenarioPromptBytes) ||
			!localAppOptionalExactText(world.GetDisplayName(), 256) {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if len(world.GetInputs()) > 0 {
			if len(world.GetInputs()) > 1 {
				return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			if err := validateLocalAppMediaInputItems(world.GetInputs(), 1, false); err != nil {
				return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
			}
		}
		if len(world.GetInputs()) == 0 && strings.TrimSpace(world.GetTextPrompt()) == "" {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		mapped := proto.Clone(world).(*runtimev1.WorldGenerateScenarioSpec)
		if err := validateWorldGenerateScenarioSpec(mapped); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_WorldGenerate{WorldGenerate: mapped}}, runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate:
		image, err := validateLocalAppImageGenerateSpec(spec.ImageGenerate)
		if err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: image,
		}}, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate:
		video, err := validateLocalAppVideoGenerateJobSpec(spec.VideoGenerate)
		if err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{
			VideoGenerate: video,
		}}, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_SpeechSynthesize:
		speech, err := validateLocalAppSpeechSynthesizeJobSpec(spec.SpeechSynthesize)
		if err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: speech,
		}}, runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_SpeechTranscribe:
		transcribe, err := validateLocalAppSpeechTranscribeJobSpec(spec.SpeechTranscribe)
		if err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{
			SpeechTranscribe: transcribe,
		}}, runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_AudioSeparate:
		if spec.AudioSeparate == nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if err := validateAudioSeparateScenarioSpec(spec.AudioSeparate); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_AudioSeparate{AudioSeparate: proto.Clone(spec.AudioSeparate).(*runtimev1.AudioSeparateScenarioSpec)}}, runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate:
		creation, err := validateLocalAppVoiceCreateJobSpec(spec.VoiceCreate)
		if err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VoiceCreate{
			VoiceCreate: creation,
		}}, runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_MusicGenerate:
		music, err := validateLocalAppMusicGenerateJobSpec(spec.MusicGenerate)
		if err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_MusicGenerate{MusicGenerate: music}}, runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_MusicTranscribe:
		if err := validateMusicTranscriptionSpec(spec.MusicTranscribe); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_MusicTranscribe{MusicTranscribe: canonicalMusicTranscriptionSpec(spec.MusicTranscribe)}}, runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE, nil
	case *runtimev1.SubmitLocalAppScenarioJobRequest_AudioVoiceConvert:
		if err := validateVoiceConvertSpec(spec.AudioVoiceConvert); err != nil {
			return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, err
		}
		return &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_AudioVoiceConvert{AudioVoiceConvert: canonicalVoiceConvertSpec(spec.AudioVoiceConvert)}}, runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT, nil
	default:
		return nil, runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r109
func validateLocalAppMusicGenerateJobSpec(spec *runtimev1.MusicGenerateScenarioSpec) (*runtimev1.MusicGenerateScenarioSpec, error) {
	if spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	// Protected boundary redline: reject disallowed Music fields (negative_prompt, style, title).
	if spec.GetNegativePrompt() != "" || spec.GetStyle() != "" || spec.GetTitle() != "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.GetDurationSeconds() < 0 || spec.GetDurationSeconds() > 600 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if err := validateLocalAppMediaInputItems(spec.GetInputs(), 16, false); err != nil {
		return nil, err
	}
	cloned := proto.Clone(spec).(*runtimev1.MusicGenerateScenarioSpec)
	if err := validateMusicGenerationRequest(cloned, nil); err != nil {
		return nil, err
	}
	return cloned, nil
}

func validateLocalAppVideoGenerateJobSpec(spec *runtimev1.VideoGenerateScenarioSpec) (*runtimev1.VideoGenerateScenarioSpec, error) {
	invalid := func() (*runtimev1.VideoGenerateScenarioSpec, error) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if spec == nil || !localAppOptionalExactText(spec.GetPrompt(), maxLocalAppScenarioPromptBytes) ||
		!localAppOptionalExactText(spec.GetNegativePrompt(), maxLocalAppScenarioPromptBytes) ||
		len(spec.GetInputs()) > maxLocalAppScenarioVideoContentItems {
		return invalid()
	}
	if _, ok := runtimev1.VideoMode_name[int32(spec.GetMode())]; !ok {
		return invalid()
	}
	if spec.GetPrompt() == "" && len(spec.GetInputs()) == 0 {
		return invalid()
	}
	if err := validateLocalAppMediaInputItems(spec.GetInputs(), maxLocalAppScenarioVideoContentItems, true); err != nil {
		return nil, err
	}
	options, err := validateLocalAppVideoGenerationOptions(spec.GetOptions())
	if err != nil {
		return nil, err
	}
	cloned := proto.Clone(spec).(*runtimev1.VideoGenerateScenarioSpec)
	cloned.Options = options
	return cloned, nil
}

func validateLocalAppVideoGenerationOptions(options *runtimev1.VideoGenerationOptions) (*runtimev1.VideoGenerationOptions, error) {
	if options == nil {
		return nil, nil
	}
	// Protected boundary redline: reject disallowed Video options (service_tier, execution_expires_after_seconds).
	if options.GetServiceTier() != "" || options.GetExecutionExpiresAfterSeconds() != 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	invalid := func() (*runtimev1.VideoGenerationOptions, error) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if !localAppOptionalExactText(options.GetResolution(), maxLocalAppScenarioVoiceHintBytes) ||
		!localAppOptionalExactText(options.GetRatio(), maxLocalAppScenarioVoiceHintBytes) ||
		options.GetDurationSeconds() < -1 || options.GetDurationSeconds() > 600 ||
		options.GetFrames() < 0 || options.GetFrames() > 100000 ||
		options.GetFps() < 0 || options.GetFps() > 120 ||
		options.Seed != nil && (options.GetSeed() < -1 || options.GetSeed() > 4_294_967_295) {
		return invalid()
	}
	return proto.Clone(options).(*runtimev1.VideoGenerationOptions), nil
}

func validateLocalAppSpeechSynthesizeJobSpec(spec *runtimev1.SpeechSynthesizeScenarioSpec) (*runtimev1.SpeechSynthesizeScenarioSpec, error) {
	invalid := func() (*runtimev1.SpeechSynthesizeScenarioSpec, error) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if spec == nil || !localAppExactText(spec.GetText(), maxLocalAppScenarioPromptBytes) ||
		!localAppOptionalExactText(spec.GetLanguage(), maxLocalAppScenarioVoiceHintBytes) ||
		!localAppOptionalExactText(spec.GetAudioFormat(), maxLocalAppScenarioVoiceHintBytes) ||
		!localAppOptionalExactText(spec.GetEmotion(), maxLocalAppScenarioOptionTextBytes) ||
		spec.GetSampleRateHz() < 0 || spec.GetSampleRateHz() > 192000 {
		return invalid()
	}
	if _, ok := runtimev1.SpeechTimingMode_name[int32(spec.GetTimingMode())]; !ok {
		return invalid()
	}
	validFloat := func(value *float32, minValue float32, maxValue float32) bool {
		return value == nil || (!math.IsNaN(float64(*value)) && !math.IsInf(float64(*value), 0) && *value >= minValue && *value <= maxValue)
	}
	if !validFloat(spec.Speed, 0, 4) || !validFloat(spec.Pitch, -24, 24) || !validFloat(spec.Volume, 0, 4) {
		return invalid()
	}
	if err := validateLocalAppVoiceReference(spec.GetVoiceRef()); err != nil {
		return nil, err
	}
	if hints := spec.GetVoiceRenderHints(); hints != nil {
		for _, value := range []float32{hints.GetStability(), hints.GetSimilarityBoost(), hints.GetStyle(), hints.GetSpeed()} {
			if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) || value < 0 || value > 10 {
				return invalid()
			}
		}
	}
	if err := validateLocalAppMediaInputItems(spec.GetInputs(), 8, false); err != nil {
		return nil, err
	}
	return proto.Clone(spec).(*runtimev1.SpeechSynthesizeScenarioSpec), nil
}

// validateLocalAppVoiceReference admits only preset or voice-asset references.
// A bare provider voice ref is Runtime-private handle truth and fails closed.
func validateLocalAppVoiceReference(ref *runtimev1.VoiceReference) error {
	if ref == nil {
		return nil
	}
	switch ref.GetKind() {
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_UNSPECIFIED:
		return nil
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET:
		if !localAppBoundedIdentifier(ref.GetPresetVoiceId()) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		return nil
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET:
		if !localAppBoundedIdentifier(ref.GetVoiceAssetId()) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		return nil
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
}

func validateLocalAppSpeechTranscribeJobSpec(spec *runtimev1.SpeechTranscribeScenarioSpec) (*runtimev1.SpeechTranscribeScenarioSpec, error) {
	invalid := func() (*runtimev1.SpeechTranscribeScenarioSpec, error) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if spec == nil || !localAppOptionalExactText(spec.GetMimeType(), maxLocalAppScenarioOptionTextBytes) ||
		!localAppOptionalExactText(spec.GetLanguage(), maxLocalAppScenarioVoiceHintBytes) ||
		!localAppOptionalExactText(spec.GetPrompt(), maxLocalAppScenarioTranscribePrompt) ||
		!localAppOptionalExactText(spec.GetResponseFormat(), maxLocalAppScenarioVoiceHintBytes) ||
		spec.GetSpeakerCount() < 0 || spec.GetSpeakerCount() > 32 {
		return invalid()
	}
	if len(spec.GetInputs()) != 1 {
		return invalid()
	}
	item := spec.GetInputs()[0]
	if item == nil {
		return invalid()
	}
	if role := item.GetRole(); role != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED && role != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE {
		return invalid()
	}
	if kind := item.GetMediaKind(); kind != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && kind != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
		return invalid()
	}
	if err := validateLocalAppMediaInputItems(spec.GetInputs(), 1, true); err != nil {
		return nil, err
	}
	return proto.Clone(spec).(*runtimev1.SpeechTranscribeScenarioSpec), nil
}

func validateLocalAppVoiceCreateJobSpec(spec *runtimev1.VoiceCreateScenarioSpec) (*runtimev1.VoiceCreateScenarioSpec, error) {
	invalid := func() (*runtimev1.VoiceCreateScenarioSpec, error) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if spec == nil {
		return invalid()
	}
	if len(spec.GetInputs()) > 0 {
		if err := validateLocalAppMediaInputItems(spec.GetInputs(), 4, true); err != nil {
			return nil, err
		}
	}
	switch source := spec.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		input := source.ReferenceAudio
		if input == nil || len(spec.GetInputs()) == 0 {
			return invalid()
		}
		if len(input.GetLanguageHints()) > maxLocalAppScenarioVoiceHintCount {
			return invalid()
		}
		for _, hint := range input.GetLanguageHints() {
			if !localAppExactText(hint, maxLocalAppScenarioVoiceHintBytes) {
				return invalid()
			}
		}
		if !localAppOptionalExactText(input.GetPreferredName(), maxLocalAppScenarioVoiceNameBytes) || !localAppOptionalExactText(input.GetText(), maxLocalAppScenarioPromptBytes) {
			return invalid()
		}
		return proto.Clone(spec).(*runtimev1.VoiceCreateScenarioSpec), nil
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		input := source.TextDescription
		if input == nil || !localAppExactText(input.GetInstructionText(), maxLocalAppScenarioVideoContentText) ||
			!localAppOptionalExactText(input.GetPreviewText(), maxLocalAppScenarioVideoContentText) ||
			!localAppOptionalExactText(input.GetLanguage(), maxLocalAppScenarioVoiceHintBytes) ||
			!localAppOptionalExactText(input.GetPreferredName(), maxLocalAppScenarioVoiceNameBytes) {
			return invalid()
		}
		return proto.Clone(spec).(*runtimev1.VoiceCreateScenarioSpec), nil
	default:
		if len(spec.GetInputs()) > 0 {
			return proto.Clone(spec).(*runtimev1.VoiceCreateScenarioSpec), nil
		}
		return invalid()
	}
}
