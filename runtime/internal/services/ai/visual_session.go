package ai

import (
	"context"
	"encoding/base64"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
)

type visualSessionRecord struct {
	owner            appAIConfigCaller
	technicalSession accountservice.LocalAppSessionID
	control          nimillm.VisualControl
}

func (s *Service) RevokeVisualSession(id string) {
	if value, ok := s.visualSessions.LoadAndDelete(id); ok {
		control := value.(*visualSessionRecord).control
		go func() { _, _ = control.Close(context.Background()) }()
	}
}

func (s *Service) OpenVisualSession(ctx context.Context, req *runtimev1.OpenVisualSessionRequest) (*runtimev1.OpenVisualSessionResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	capability := aicapabilities.VideoPortraitAnimate
	var portraitID string
	switch source := req.GetSource().(type) {
	case *runtimev1.OpenVisualSessionRequest_Portrait:
		portraitID = source.Portrait.GetPortraitArtifactId()
	case *runtimev1.OpenVisualSessionRequest_HostedConversation:
		capability = aicapabilities.RealtimeInteract
		portraitID = source.HostedConversation.GetPortraitArtifactId()
		if strings.TrimSpace(source.HostedConversation.GetPersona()) == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	case *runtimev1.OpenVisualSessionRequest_CameraTransform:
		capability = aicapabilities.VideoTransform
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if capability != aicapabilities.VideoTransform && !localAppBoundedIdentifier(portraitID) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	caller, err := realtimeAppCaller(ctx)
	if err != nil {
		return nil, err
	}
	ctx, err = appConfigSelectionContext(ctx, req.GetSelection(), req.GetRoutePolicy())
	if err != nil {
		return nil, err
	}
	head := &runtimev1.ScenarioRequestHead{AppId: caller.appID, SubjectUserId: caller.accountNamespace, Selection: req.GetSelection(), RoutePolicy: req.GetRoutePolicy()}
	ctx, intent, err := s.captureScenarioExecutionIntent(ctx, head, capability)
	if err != nil {
		return nil, err
	}
	if !intent.IsCloud() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	input := nimillm.VisualSessionInput{Request: req}
	if portraitID != "" {
		input.PortraitURI, err = s.visualImageURI(ctx, head, portraitID)
		if err != nil {
			return nil, err
		}
	}
	if edit := req.GetCameraTransform(); edit != nil {
		input.ReferenceImages, err = s.cameraEditImages(ctx, head, edit)
		if err != nil {
			return nil, err
		}
	}
	if voice := req.GetHostedConversation().GetVoice(); voice != nil {
		switch voice.GetReference().(type) {
		case *runtimev1.VoiceReference_PresetVoiceId:
			if voice.GetKind() != runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
			}
			input.Voice = voice.GetPresetVoiceId()
		case *runtimev1.VoiceReference_VoiceAssetId:
			if voice.GetKind() != runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
			}
			target := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{Provider: intent.CloudModelTarget.GetProvider(), ProviderModelID: intent.CloudModelTarget.GetModelId(), ConnectorID: intent.ConnectorRef, ProviderBindingID: intent.CloudModelTarget.GetProviderBindingId()}}
			resolved, err := s.resolveSynthesizeSpeechSpecVoiceRefForTarget(ctx, head, target, &runtimev1.SpeechSynthesizeScenarioSpec{VoiceRef: voice})
			if err != nil {
				return nil, err
			}
			input.Voice = resolved.GetVoiceRef().GetProviderVoiceRef()
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
	}
	control, presentation, err := s.remoteRealtimeHost.OpenVisualSession(ctx, s.speechCatalog, caller.accountNamespace, intent.ConnectorRef, capability, intent.CloudModelTarget, input)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		_, closeErr := control.Close(context.Background())
		if closeErr != nil {
			return nil, closeErr
		}
		return nil, err
	}
	id := ulid.Make().String()
	record := &visualSessionRecord{control: control, owner: caller}
	var invalidated <-chan struct{}
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		record.technicalSession = decision.SessionID
		invalidated = decision.SessionInvalidated
	}
	s.visualSessions.Store(id, record)
	go func() {
		select {
		case <-invalidated:
			s.visualSessions.Delete(id)
		case <-control.Done():
			time.AfterFunc(5*time.Minute, func() { s.visualSessions.Delete(id) })
		}
		accounting, closeErr := control.Close(context.Background())
		if s.logger != nil {
			attrs := []any{"session_id", id, "ended", accounting.Ended}
			if accounting.BilledSeconds != nil {
				attrs = append(attrs, "billed_seconds", *accounting.BilledSeconds)
			}
			if accounting.CreditsCost != nil {
				attrs = append(attrs, "credits_cost", *accounting.CreditsCost)
			}
			s.logger.Info("visual session provider accounting", attrs...)
			if closeErr != nil {
				s.logger.Warn("visual session provider accounting incomplete", "session_id", id)
			}
		}
	}()
	return &runtimev1.OpenVisualSessionResponse{VisualSessionId: id, Generation: 1, Presentation: presentation, InputAudio: control.InputAudio()}, nil
}

func (s *Service) visualImageURI(ctx context.Context, head *runtimev1.ScenarioRequestHead, id string) (string, error) {
	b, mime, err := s.resolveOwnedMediaArtifactBytes(ctx, head, id, "image/", (20<<20)-1)
	if err != nil {
		return "", err
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b), nil
}
func (s *Service) cameraEditImages(ctx context.Context, head *runtimev1.ScenarioRequestHead, edit *runtimev1.VideoTransformScenarioSpec) ([]string, error) {
	if len(edit.Inputs) > 2 || edit.VoiceRef != nil || edit.Text != "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	images := make([]string, 0, len(edit.Inputs))
	for _, item := range edit.Inputs {
		if item.GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE || item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE || item.GetRef().GetArtifactId() == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		uri, err := s.visualImageURI(ctx, head, item.Ref.GetArtifactId())
		if err != nil {
			return nil, err
		}
		images = append(images, uri)
	}
	return images, nil
}

func (s *Service) visualControl(ctx context.Context, id string) (nimillm.VisualControl, error) {
	caller, err := realtimeAppCaller(ctx)
	if err != nil {
		return nil, err
	}
	v, ok := s.visualSessions.Load(id)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	record := v.(*visualSessionRecord)
	if record.owner.appID != caller.appID || record.owner.accountNamespace != caller.accountNamespace || !sameLiveRealtimeOwner(ctx, record.technicalSession) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	return record.control, nil
}

func (s *Service) AppendVisualSessionInput(ctx context.Context, req *runtimev1.AppendVisualSessionInputRequest) (*runtimev1.AppendVisualSessionInputResponse, error) {
	control, err := s.visualControl(ctx, req.GetVisualSessionId())
	if err != nil {
		return nil, err
	}
	if req.GetScene() != nil || req.GetCameraEdit() != nil {
		caller, err := realtimeAppCaller(ctx)
		if err != nil {
			return nil, err
		}
		head := &runtimev1.ScenarioRequestHead{AppId: caller.appID, SubjectUserId: caller.accountNamespace}
		var images []string
		if change := req.GetScene(); change != nil {
			image, err := s.visualImageURI(ctx, head, change.ImageArtifactId)
			if err != nil {
				return nil, err
			}
			images = []string{image}
		} else {
			images, err = s.cameraEditImages(ctx, head, req.GetCameraEdit())
			if err != nil {
				return nil, err
			}
		}
		if err := control.ChangeScene(ctx, req, images); err != nil {
			return nil, err
		}
	} else if err := control.Append(ctx, req); err != nil {
		return nil, err
	}
	return &runtimev1.AppendVisualSessionInputResponse{}, nil
}

func (s *Service) InterruptVisualSession(ctx context.Context, req *runtimev1.InterruptVisualSessionRequest) (*runtimev1.InterruptVisualSessionResponse, error) {
	control, err := s.visualControl(ctx, req.GetVisualSessionId())
	if err != nil {
		return nil, err
	}
	generation, err := control.Interrupt(ctx, req.Generation)
	if err != nil {
		return nil, err
	}
	return &runtimev1.InterruptVisualSessionResponse{Generation: generation, InterruptSent: true}, nil
}

func (s *Service) CloseVisualSession(ctx context.Context, req *runtimev1.CloseVisualSessionRequest) (*runtimev1.CloseVisualSessionResponse, error) {
	control, err := s.visualControl(ctx, req.GetVisualSessionId())
	if err != nil {
		return nil, err
	}
	accounting, _ := control.Close(context.Background())
	return &runtimev1.CloseVisualSessionResponse{Ended: accounting.Ended}, nil
}

func (s *Service) ReadVisualSessionEvents(req *runtimev1.ReadVisualSessionEventsRequest, stream runtimev1.RuntimeAiVisualSessionService_ReadVisualSessionEventsServer) error {
	control, err := s.visualControl(stream.Context(), req.GetVisualSessionId())
	if err != nil {
		return err
	}
	select {
	case <-stream.Context().Done():
		return stream.Context().Err()
	case <-control.Done():
		return stream.Send(&runtimev1.VisualSessionEvent{EndReason: control.EndReason()})
	}
}
