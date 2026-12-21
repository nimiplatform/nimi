package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type cloudMediaEffectiveInputs struct {
	implementation     *runtimev1.CapabilityImplementationIdentity
	cloudTarget        *runtimev1.CloudModelTarget
	wireDialect        string
	providerBindingID  string
	target             remoteexecution.CloudDialectTarget
	voiceTarget        *runtimeidentity.Target
	connector          connector.ConnectorRecord
	defaults           *structpb.Struct
	request            *runtimev1.SubmitScenarioJobRequest
	streamBehavior     string
	traceID            string
	appID              string
	accountID          string
	jobID              string
	resolvedAssembly   *cloudResolvedAssembly
	capturedMedia      *mediacustody.CapturedSet
	stagedInputs       []pendingJobBodyInput
	pikaUploadRecorder func(nimillm.PikaInputUpload) error
}

type cloudMediaRouteComposition struct {
	intent         executionintent.Intent
	implementation *runtimev1.CapabilityImplementationIdentity
	cloudTarget    *runtimev1.CloudModelTarget
	target         remoteexecution.CloudDialectTarget
	connector      connector.ConnectorRecord
	resolution     connector.CloudTargetResolution
	appID          string
	accountID      string
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r091
func (s *Service) resolveCloudMediaRouteComposition(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	capabilityContract string,
) (*cloudMediaRouteComposition, error) {
	if s == nil || head == nil || strings.TrimSpace(capabilityContract) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveCloudMediaConsumerIntent(ctx, head, capabilityContract)
	if err != nil {
		return nil, err
	}
	if !intent.IsAIConfigCloud() || intent.CapabilityContract != capabilityContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	accountID := scenarioTargetSubjectUserID(ctx, head)
	resolution, err := connector.ResolveAccountCloudTarget(
		s.connStore,
		s.speechCatalog,
		accountID,
		capabilityContract,
		intent.ConnectorRef,
		intent.CloudModelTarget,
	)
	if err != nil {
		return nil, err
	}
	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, &resolution); err != nil {
		return nil, err
	}
	provider := strings.TrimSpace(resolution.Target.GetProvider())
	modelID := strings.TrimSpace(resolution.Target.GetModelId())
	wireDialect := strings.TrimSpace(resolution.Target.GetWireDialect())
	providerBindingID := resolution.ProviderBindingID()
	if !connector.IsCloudDialect(capabilityContract, wireDialect) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	implementation := cloudImplementationIdentityForTarget(provider, capabilityContract)
	cloudTarget, _ := proto.Clone(resolution.Target).(*runtimev1.CloudModelTarget)
	target := remoteexecution.CloudDialectTarget{
		ProviderID: provider,
		ModelID:    modelID,
		Dialect:    wireDialect,
		BindingID:  providerBindingID,
		Capability: capabilityContract,
		Quirks:     connector.DialectQuirksForTarget(provider, wireDialect, modelID, resolution.CatalogModel),
	}
	return &cloudMediaRouteComposition{
		intent:         intent,
		implementation: implementation,
		cloudTarget:    cloudTarget,
		target:         target,
		connector:      resolution.Record,
		resolution:     resolution,
		appID:          strings.TrimSpace(head.GetAppId()),
		accountID:      accountID,
	}, nil
}

func (input *cloudMediaEffectiveInputs) release() {
	if input == nil {
		return
	}
	if input.capturedMedia != nil {
		_ = input.capturedMedia.Close()
		input.capturedMedia = nil
	}
	input.implementation = nil
	input.cloudTarget = nil
	input.wireDialect = ""
	input.providerBindingID = ""
	input.target = remoteexecution.CloudDialectTarget{}
	input.voiceTarget = nil
	input.connector = connector.ConnectorRecord{}
	input.defaults = nil
	input.request = nil
	input.streamBehavior = cloudMediaStreamNone
	input.jobID = ""
	input.resolvedAssembly = nil
	input.pikaUploadRecorder = nil
	releasePendingJobBodyInputs(input.stagedInputs)
	input.stagedInputs = nil
}

func (input *cloudMediaEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	if id := strings.TrimSpace(input.cloudTarget.GetModelId()); id != "" {
		return id
	}
	return input.target.ProviderModelID()
}

func (input *cloudMediaEffectiveInputs) providerName() string {
	if input == nil {
		return ""
	}
	if p := strings.TrimSpace(input.cloudTarget.GetProvider()); p != "" {
		return p
	}
	if p := strings.TrimSpace(input.target.Provider()); p != "" {
		return p
	}
	return strings.TrimSpace(input.connector.Provider)
}

func (input *cloudMediaEffectiveInputs) capabilityContract() string {
	if input == nil {
		return ""
	}
	if input.resolvedAssembly != nil && strings.TrimSpace(input.resolvedAssembly.CapabilityContract) != "" {
		return input.resolvedAssembly.CapabilityContract
	}
	if c := strings.TrimSpace(input.target.CapabilityContract()); c != "" {
		return c
	}
	if input.request != nil {
		return scenarioTargetCapability(input.request.GetScenarioType())
	}
	return ""
}

func (input *cloudMediaEffectiveInputs) streamMode() string {
	if input == nil {
		return cloudMediaStreamNone
	}
	return input.streamBehavior
}

func (input *cloudMediaEffectiveInputs) dispatchAudit() remoteexecution.MediaDispatchAudit {
	if input == nil {
		return remoteexecution.MediaDispatchAudit{}
	}
	return remoteexecution.MediaDispatchAudit{
		Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, RoutePolicy: input.request.GetHead().GetRoutePolicy(), JobID: input.jobID,
		AppID:              input.appID,
		AccountID:          input.accountID,
		TraceID:            input.traceID,
		CapabilityContract: input.capabilityContract(),
		ImplementationID:   input.implementation.GetImplementationId(),
		DriverID:           input.implementation.GetDriverId(),
		DriverDialect:      input.implementation.GetDriverDialect(),
		ConnectorID:        input.connector.ConnectorID,
		Provider:           input.providerName(),
		ProviderModelID:    input.modelResolved(),
		WireDialect:        input.wireDialect,
		Region:             input.target.Region(),
	}
}

func lookupCloudMediaBaseDialect(capabilityContract, wireDialect string) (nimillm.BaseDialect, error) {
	reg := connector.CloudDialectRegistry()
	switch capabilityContract {
	case aicapabilities.ImageGenerate:
		if d, err := reg.ResolveImage(wireDialect); err == nil && d != nil {
			return d, nil
		}
		return reg.ResolveAsyncImage(wireDialect)
	case aicapabilities.VideoGenerate:
		return reg.ResolveVideo(wireDialect)
	case aicapabilities.WorldGenerate:
		return reg.ResolveWorld(wireDialect)
	case aicapabilities.AudioSynthesize:
		return reg.ResolveSpeech(wireDialect)
	case aicapabilities.AudioTranscribe:
		return reg.ResolveTranscribe(wireDialect)
	case aicapabilities.MusicGenerate:
		if d, err := reg.ResolveMusic(wireDialect); err == nil && d != nil {
			return d, nil
		}
		return reg.ResolveAsyncMusic(wireDialect)
	case aicapabilities.SoundEffectGenerate:
		if d, err := reg.ResolveSoundEffect(wireDialect); err == nil {
			return d, nil
		}
		return reg.ResolveAsyncSoundEffect(wireDialect)
	case aicapabilities.VideoPortraitAnimate, aicapabilities.VideoTransform, aicapabilities.VideoUpscale:
		return reg.Resolve(wireDialect, capabilityContract)
	default:
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

// captureCloudMediaEffectiveInputs is the r006 fixation point for all admitted
// Cloud media modalities routed through canonical nimillm Dialects.
// The graph returned from this function is immutable, cloned, and credential-free.
func (s *Service) captureCloudMediaEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	request *runtimev1.SubmitScenarioJobRequest,
	mode runtimev1.ExecutionMode,
) (*cloudMediaEffectiveInputs, error) {
	if s == nil || head == nil || request == nil || request.GetSpec() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}

	capabilityContract := scenarioTargetCapability(request.GetScenarioType())
	composition, err := s.resolveCloudMediaRouteComposition(ctx, head, capabilityContract)
	if err != nil {
		return nil, err
	}
	intent := composition.intent
	target := composition.target
	resolution := composition.resolution
	accountID := composition.accountID
	connectorRecord := composition.connector
	provider := target.Provider()
	modelID := target.ProviderModelID()
	wireDialect := target.WireDialect()
	providerBindingID := target.ProviderBindingID()

	baseDialect, dialectErr := lookupCloudMediaBaseDialect(capabilityContract, wireDialect)
	if dialectErr != nil || baseDialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	quirks := target.Quirks
	surface := baseDialect.Surface(quirks)

	effectiveRequest := cloneSubmitScenarioJobRequest(request)
	if effectiveRequest == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	effectiveRequest.Head = cloneScenarioHead(effectiveRequest.GetHead())
	effectiveRequest.Head.AppId = composition.appID
	effectiveRequest.Head.SubjectUserId = accountID
	effectiveRequest.ExecutionMode = mode

	voiceTarget := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID:       connectorRecord.ConnectorID,
		ProviderModelID:   modelID,
		Provider:          provider,
		ProviderBindingID: providerBindingID,
	}}
	if !voiceTarget.Valid() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	streamMode := cloudMediaStreamNone
	var capturedMedia *mediacustody.CapturedSet
	var stagedInputs []pendingJobBodyInput
	releaseCaptured := func() {
		if capturedMedia != nil {
			_ = capturedMedia.Close()
			capturedMedia = nil
		}
		releasePendingJobBodyInputs(stagedInputs)
		stagedInputs = nil
	}

	switch effectiveRequest.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		if mode != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB && mode != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		imageSpec := effectiveRequest.GetSpec().GetImageGenerate()
		if imageSpec == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if err := applyCloudImageDefaults(imageSpec, intent.Defaults); err != nil {
			return nil, err
		}
		format := strings.ToLower(strings.TrimSpace(imageSpec.GetOutputFormat()))
		if provider == "openai" && imageSpec.GetBackground() == "transparent" && (format == "gif" || format == "svg") {
			return nil, aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: wireDialect, Field: "background",
			}, "OpenAI transparent backgrounds require PNG or WebP output")
		}
		if provider == "openai" && format == "svg" {
			if !connector.ValidSVGAuthor(connectorRecord.SVGAuthor) {
				return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{
					Message:    "SVG output requires an explicitly configured author model",
					ActionHint: "configure_svg_author",
				})
			}
			_, svgErr := connector.ResolveAccountCloudTarget(s.connStore, s.speechCatalog, accountID, aicapabilities.TextGenerate, connectorRecord.ConnectorID, &runtimev1.CloudModelTarget{
				Provider:     provider,
				ModelId:      connectorRecord.SVGAuthor.ProviderModelID,
				WireDialect:  connectorRecord.SVGAuthor.WireDialect,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			})
			if svgErr != nil {
				return nil, svgErr
			}
		}
		// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-cloud-image
		capturedSet, captureErr := s.captureCloudImageInputs(ctx, effectiveRequest.GetHead(), imageSpec, baseDialect, quirks)
		if captureErr != nil {
			return nil, captureErr
		}
		if err := validateCloudImageSpecFields(ctx, baseDialect.ID(), surface, imageSpec, capturedSet); err != nil {
			if capturedSet != nil {
				_ = capturedSet.Close()
			}
			return nil, err
		}
		if capturedSet != nil {
			if mode == runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				var stageErr error
				stagedInputs, stageErr = pendingJobBodyInputsFromCapturedSet(ctx, capturedSet)
				if stageErr != nil {
					return nil, stageErr
				}
			} else {
				capturedMedia = capturedSet
			}
		}

	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		if u := effectiveRequest.GetSpec().GetVideoUpscale(); u != nil && !slices.Contains(resolution.CapabilityProfile.GetVideo().GetSupportedResolutions(), u.TargetResolution) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		stagedInputs, err = s.captureVisualJobInputs(ctx, effectiveRequest.GetHead(), visualJobInputs(effectiveRequest.GetSpec()), baseDialect.ID(), baseDialect.CustodyBudget(quirks))
		if err != nil {
			return nil, err
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		videoSpec := effectiveRequest.GetSpec().GetVideoGenerate()
		if videoSpec == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if err := validateCloudVideoSpecAgainstSurface(surface, videoSpec); err != nil {
			return nil, err
		}
		var videoErr error
		stagedInputs, videoErr = s.captureCloudVideoInputs(ctx, effectiveRequest.GetHead(), provider, videoSpec, baseDialect, quirks)
		if videoErr != nil {
			return nil, videoErr
		}

	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		worldSpec := effectiveRequest.GetSpec().GetWorldGenerate()
		if worldSpec == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		worldStaged, worldErr := s.captureCloudWorldInputs(ctx, effectiveRequest.GetHead(), provider, worldSpec, baseDialect, quirks)
		if worldErr != nil {
			return nil, worldErr
		}
		stagedInputs = append(stagedInputs, worldStaged...)

	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		speechSpec := effectiveRequest.GetSpec().GetSpeechSynthesize()
		if speechSpec == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if capabilitydriver.SpeechSpecIdentityInput(speechSpec) != nil || capabilitydriver.SpeechSpecPerformanceInput(speechSpec) != nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if err := applyAppSpeechPreset(speechSpec, intent.ConfigOwner, intent.Defaults.GetFields()["voiceId"]); err != nil {
			return nil, err
		}
		if err := validateCloudSpeechSpecAgainstSurface(wireDialect, surface, speechSpec, effectiveRequest.GetExtensions()); err != nil {
			return nil, err
		}
		effectiveSpec, resolveErr := s.resolveSynthesizeSpeechSpecVoiceRefForTarget(ctx, head, voiceTarget, speechSpec)
		if resolveErr != nil {
			return nil, resolveErr
		}
		effectiveRequest.Spec.Spec = &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: effectiveSpec}
		if mode == runtimev1.ExecutionMode_EXECUTION_MODE_STREAM {
			speechDialect, ok := baseDialect.(nimillm.SpeechDialect)
			if !ok {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
			}
			streamMode = cloudMediaStreamSimulated
			if speechDialect.SupportsNativeStream() {
				streamMode = cloudMediaStreamNative
			}
		}
		if wireDialect == nimillm.DialectDashScopeTTS && effectiveSpec.GetVoiceRef() == nil && s.speechCatalog != nil {
			if voices, _, _, voiceErr := resolveCatalogVoicesForSubject(ctx, modelID, provider, s.speechCatalog); voiceErr == nil && len(voices) > 0 {
				effectiveSpec.VoiceRef = &runtimev1.VoiceReference{
					Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
					Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: voices[0].GetVoiceId()},
				}
			}
		}

	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		sttSpec := effectiveRequest.GetSpec().GetSpeechTranscribe()
		if sttSpec == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		// Baseline redline: universal LOCAL_ONLY MUST fail closed on Cloud routes!
		if effectiveRequest.GetHead().GetRoutePolicy() == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		if err := validateCloudTranscribeSpecAgainstSurface(surface, sttSpec); err != nil {
			return nil, err
		}
		sttSet, sttErr := s.captureCloudTranscribeInputs(ctx, effectiveRequest.GetHead(), sttSpec, baseDialect, quirks)
		if sttErr != nil {
			return nil, sttErr
		}
		if mode == runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
			var stageErr error
			stagedInputs, stageErr = pendingJobBodyInputsFromCapturedSet(ctx, sttSet)
			if stageErr != nil {
				return nil, stageErr
			}
		} else {
			capturedMedia = sttSet
		}

	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		musicSpec := effectiveRequest.GetSpec().GetMusicGenerate()
		if musicSpec == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if musicSpec.GetReturnGeneratedScore() && !surface.SupportsField("return_generated_score") {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if capabilitydriver.MusicSpecScoreInput(musicSpec) != nil && !surface.SupportsRole(mediacustody.RoleScore) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if err := validateCloudMusicSpecAgainstSurface(surface, musicSpec); err != nil {
			return nil, err
		}
		if surface.MusicDuration != nil {
			frozenDur, ok := surface.MusicDuration.ResolveSubmitDuration(musicSpec.GetDurationSeconds())
			if !ok {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
			musicSpec.DurationSeconds = frozenDur
		}
		if s.canonicalAudio == nil {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE)
		}
		if err := s.canonicalAudio.Ensure(ctx); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE)
		}
		if !filepath.IsAbs(s.localMusicStagingRoot) {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
		}
		if len(musicSpec.GetInputs()) > 0 {
			for _, item := range musicSpec.GetInputs() {
				if item == nil || item.GetRef() == nil {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
				}
				if rawID := item.GetRef().GetArtifactId(); rawID != "" && rawID != strings.TrimSpace(rawID) {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
				}
			}
			captureInputs, convErr := mediacustody.CaptureInputsFromProto(musicSpec.GetInputs())
			if convErr != nil {
				return nil, convErr
			}
			for _, in := range captureInputs {
				if !surface.SupportsRole(in.Role) {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
			}
			musicBudget := baseDialect.CustodyBudget(quirks)
			set, captureErr := mediacustody.Capture(ctx, s.mediaCustodyDeps(effectiveRequest.GetHead(), false), mediacustody.CaptureRequest{
				Caller:  s.mediaCustodyCaller(ctx, effectiveRequest.GetHead()),
				Dialect: baseDialect.ID(),
				Budget:  musicBudget,
				Inputs:  captureInputs,
			})
			if captureErr != nil {
				return nil, captureErr
			}
			musicStaged, stageErr := s.stageCapturedCloudMusicInputs(ctx, musicSpec.GetDurationSeconds(), set)
			_ = set.Close()
			if stageErr != nil {
				return nil, stageErr
			}
			stagedInputs = append(stagedInputs, musicStaged...)
		}

	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		sfxSpec := effectiveRequest.GetSpec().GetSoundEffectGenerate()
		if err := validateSoundEffectSpec(sfxSpec); err != nil {
			return nil, err
		}
		if len(sfxSpec.TimingCues) > 0 && !surface.SupportsField("timing_cues") {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}

	default:
		if mode == runtimev1.ExecutionMode_EXECUTION_MODE_STREAM {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
	}

	if err := validateSubmitScenarioAsyncJobRequest(effectiveRequest); err != nil {
		releaseCaptured()
		return nil, err
	}

	implementation, _ := proto.Clone(composition.implementation).(*runtimev1.CapabilityImplementationIdentity)
	cloudTarget, _ := proto.Clone(resolution.Target).(*runtimev1.CloudModelTarget)
	defaults, _ := proto.Clone(intent.Defaults).(*structpb.Struct)
	effective := &cloudMediaEffectiveInputs{
		implementation:    implementation,
		cloudTarget:       cloudTarget,
		wireDialect:       wireDialect,
		providerBindingID: providerBindingID,
		target:            target,
		voiceTarget:       voiceTarget.Clone(),
		connector:         connectorRecord,
		defaults:          defaults,
		request:           effectiveRequest,
		streamBehavior:    streamMode,
		traceID:           ulid.Make().String(),
		appID:             composition.appID,
		accountID:         accountID,
		capturedMedia:     capturedMedia,
	}
	effective.resolvedAssembly, err = newCloudResolvedAssembly(
		cloudResolvedRequestMedia, capabilityContract, implementation, cloudTarget, connectorRecord, quirks,
		defaults, effectiveRequest, mode, streamMode, effective.traceID, effective.appID, effective.accountID, nil,
	)
	if err != nil {
		releaseCaptured()
		effective.capturedMedia = nil
		effective.release()
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "Cloud ResolvedAssembly capture failed"})
	}
	effective.stagedInputs = stagedInputs
	if len(stagedInputs) > 0 {
		effective.resolvedAssembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	} else if capturedMedia != nil {
		effective.resolvedAssembly.Inputs = capturedMedia.Inputs()
	}
	if err := s.auditCloudMediaCapture(effective); err != nil {
		effective.release()
		return nil, err
	}
	return effective, nil
}

func (s *Service) captureCloudVideoInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	provider string,
	spec *runtimev1.VideoGenerateScenarioSpec,
	dialect nimillm.BaseDialect,
	quirks *nimillm.DialectQuirks,
) ([]pendingJobBodyInput, error) {
	budget := dialect.CustodyBudget(quirks)
	if !dialect.Surface(quirks).UsesInputTransport(nimillm.InputTransportRelayRequired) {
		limit := int64(64 << 20)
		if provider == "volcengine" || provider == "minimax" {
			limit = 64_000_000
		}
		if budget.MaxTotalBytes <= 0 || budget.MaxTotalBytes > limit {
			budget.MaxTotalBytes = limit
		}
	}
	return s.captureVisualJobInputs(ctx, head, spec.GetInputs(), dialect.ID(), budget)
}

func (s *Service) captureVisualJobInputs(ctx context.Context, head *runtimev1.ScenarioRequestHead, items []*runtimev1.MediaInputItem, dialectID string, budget mediacustody.CustodyBudget) ([]pendingJobBodyInput, error) {
	if len(items) == 0 {
		return nil, nil
	}
	for _, item := range items {
		if item == nil || item.GetRef() == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if rawID := item.GetRef().GetArtifactId(); rawID != "" && rawID != strings.TrimSpace(rawID) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
	}
	captureInputs, err := mediacustody.CaptureInputsFromProto(items)
	if err != nil {
		return nil, err
	}
	for index := range captureInputs {
		if captureInputs[index].Attributes == nil {
			captureInputs[index].Attributes = map[string]string{}
		}
		captureInputs[index].Attributes["cloud_slot"] = cloudSlotVideoMediaReference
		captureInputs[index].Attributes["content_index"] = strconv.Itoa(index)
	}
	if len(captureInputs) == 0 {
		return nil, nil
	}
	return s.captureCloudJobBodies(ctx, head, mediacustody.CaptureRequest{
		Caller: s.mediaCustodyCaller(ctx, head), Dialect: dialectID, Budget: budget, Inputs: captureInputs,
	})
}

func (s *Service) captureCloudWorldInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	provider string,
	spec *runtimev1.WorldGenerateScenarioSpec,
	dialect nimillm.BaseDialect,
	quirks *nimillm.DialectQuirks,
) ([]pendingJobBodyInput, error) {
	if spec == nil || len(spec.GetInputs()) == 0 {
		return nil, nil
	}
	for _, item := range spec.GetInputs() {
		if item == nil || item.GetRef() == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if rawID := item.GetRef().GetArtifactId(); rawID != "" && rawID != strings.TrimSpace(rawID) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
	}
	captureInputs, convErr := mediacustody.CaptureInputsFromProto(spec.GetInputs())
	if convErr != nil {
		return nil, convErr
	}
	surface := dialect.Surface(quirks)
	for i := range captureInputs {
		if !surface.SupportsRole(captureInputs[i].Role) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if captureInputs[i].Attributes == nil {
			captureInputs[i].Attributes = map[string]string{}
		}
		captureInputs[i].Attributes["cloud_slot"] = cloudSlotImageReference
	}
	worldBudget := dialect.CustodyBudget(quirks)
	maxWorldBytes := int64(32 << 20)
	if provider == "spaitial" {
		maxWorldBytes = 25_000_000
	}
	if worldBudget.MaxTotalBytes <= 0 || worldBudget.MaxTotalBytes > maxWorldBytes {
		worldBudget.MaxTotalBytes = maxWorldBytes
	}
	set, captureErr := mediacustody.Capture(ctx, s.mediaCustodyDeps(head, false), mediacustody.CaptureRequest{
		Caller:  s.mediaCustodyCaller(ctx, head),
		Dialect: dialect.ID(),
		Budget:  worldBudget,
		Inputs:  captureInputs,
	})
	if captureErr != nil {
		return nil, captureErr
	}
	return pendingJobBodyInputsFromCapturedSet(ctx, set)
}

func (s *Service) stageCapturedCloudMusicInputs(
	ctx context.Context,
	budgetSeconds int32,
	set *mediacustody.CapturedSet,
) ([]pendingJobBodyInput, error) {
	if set == nil {
		return nil, nil
	}
	inputs := set.Inputs()
	if len(inputs) == 0 {
		return nil, nil
	}
	staged := make([]pendingJobBodyInput, 0, len(inputs))
	for _, in := range inputs {
		if in.SourceKind != mediacustody.SourceKindArtifact {
			releasePendingJobBodyInputs(staged)
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		switch in.MediaKind {
		case mediacustody.MediaKindAudio:
			if in.CanonicalAudio == nil || in.MIMEType != "audio/wav" {
				releasePendingJobBodyInputs(staged)
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			raw, readErr := set.Bytes(ctx, in)
			if readErr != nil {
				releasePendingJobBodyInputs(staged)
				return nil, readErr
			}
			start, end := uint64(0), in.CanonicalAudio.FrameCount
			if rawStart := strings.TrimSpace(in.Attributes["audio_start_frame"]); rawStart != "" {
				parsed, parseErr := strconv.ParseUint(rawStart, 10, 64)
				if parseErr != nil {
					releasePendingJobBodyInputs(staged)
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
				}
				start = parsed
			}
			if rawEnd := strings.TrimSpace(in.Attributes["audio_end_frame"]); rawEnd != "" {
				parsed, parseErr := strconv.ParseUint(rawEnd, 10, 64)
				if parseErr != nil {
					releasePendingJobBodyInputs(staged)
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
				}
				end = parsed
			}
			sliced, rangeErr := audiomedia.ReadRange(
				ctx,
				bytes.NewReader(raw),
				audiomedia.Facts{
					SampleRateHz: in.CanonicalAudio.SampleRateHz,
					Channels:     in.CanonicalAudio.Channels,
					FrameCount:   in.CanonicalAudio.FrameCount,
					SizeBytes:    in.SizeBytes,
					DataOffset:   in.CanonicalAudio.DataOffset,
				},
				start,
				end,
				32<<20,
			)
			if rangeErr != nil {
				releasePendingJobBodyInputs(staged)
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
			durationSeconds := float64(end-start) / float64(in.CanonicalAudio.SampleRateHz)
			staged = append(staged, newPendingBytesInput(
				in.Role,
				in.MediaKind,
				in.Ordinal,
				in.ArtifactID,
				"audio/wav",
				sliced,
				0,
				0,
				map[string]string{
					"cloud_slot":       cloudSlotMusicReference,
					"duration_seconds": strconv.FormatFloat(durationSeconds, 'g', -1, 64),
				},
			))

		case mediacustody.MediaKindVideo:
			if in.MIMEType != "video/mp4" || in.SizeBytes <= 0 || in.SizeBytes > 32<<20 {
				releasePendingJobBodyInputs(staged)
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			inspector, ok := s.localVideoMedia.(interface {
				InspectDuration(context.Context, string) (time.Duration, error)
			})
			if !ok || !filepath.IsAbs(s.localMusicStagingRoot) {
				releasePendingJobBodyInputs(staged)
				return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE)
			}
			borrowedPath, releaseFile, borrowErr := set.BorrowFile(ctx, in)
			if borrowErr != nil {
				releasePendingJobBodyInputs(staged)
				return nil, borrowErr
			}
			duration, durErr := inspector.InspectDuration(ctx, borrowedPath)
			releaseFile()
			if durErr != nil {
				releasePendingJobBodyInputs(staged)
				return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, durErr, grpcerr.ReasonOptions{})
			}
			if budgetSeconds <= 0 || duration > time.Duration(budgetSeconds)*time.Second {
				releasePendingJobBodyInputs(staged)
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
			raw, readErr := set.Bytes(ctx, in)
			if readErr != nil {
				releasePendingJobBodyInputs(staged)
				return nil, readErr
			}
			staged = append(staged, newPendingBytesInput(
				in.Role,
				in.MediaKind,
				in.Ordinal,
				in.ArtifactID,
				in.MIMEType,
				raw,
				0,
				0,
				map[string]string{"cloud_slot": cloudSlotMusicVideoReference},
			))

		default:
			releasePendingJobBodyInputs(staged)
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	return staged, nil
}

func (s *Service) captureCloudTranscribeInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.SpeechTranscribeScenarioSpec,
	dialect nimillm.BaseDialect,
	quirks *nimillm.DialectQuirks,
) (*mediacustody.CapturedSet, error) {
	if spec == nil || len(spec.GetInputs()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	surface := dialect.Surface(quirks)
	budget := dialect.CustodyBudget(quirks)
	maxBytes := int64(64 << 20)
	if budget.MaxTotalBytes > 0 && budget.MaxTotalBytes < maxBytes {
		maxBytes = budget.MaxTotalBytes
	}
	if roleSurface, ok := surface.SupportedInputRoles[mediacustody.RoleSource]; ok && roleSurface.MaxBytes > 0 && roleSurface.MaxBytes < maxBytes {
		maxBytes = roleSurface.MaxBytes
	}
	if budget.MaxTotalBytes <= 0 || budget.MaxTotalBytes > maxBytes {
		budget.MaxTotalBytes = maxBytes
	}

	captureInputs := make([]mediacustody.CaptureInput, 0, len(spec.GetInputs()))
	for _, item := range spec.GetInputs() {
		if item == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		ref := item.GetRef()
		if ref == nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if strings.TrimSpace(ref.GetHttpsUrl()) != "" && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED,
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		rawArtID := ref.GetArtifactId()
		artID := strings.TrimSpace(rawArtID)
		if rawArtID != "" && artID != rawArtID {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
		captureInputs = append(captureInputs, mediacustody.CaptureInput{
			Role:       mediacustody.RoleSource,
			MediaKind:  mediacustody.MediaKindAudio,
			ArtifactID: artID,
			RemoteURL:  ref.GetHttpsUrl(),
			Attributes: map[string]string{"cloud_slot": cloudSlotSpeechAudio},
		})
	}
	set, err := mediacustody.Capture(ctx, s.mediaCustodyDeps(head, false), mediacustody.CaptureRequest{
		Caller:  s.mediaCustodyCaller(ctx, head),
		Dialect: dialect.ID(),
		Budget:  budget,
		Inputs:  captureInputs,
	})
	if err != nil {
		return nil, err
	}
	if len(set.Inputs()) == 0 {
		_ = set.Close()
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return set, nil
}

func (s *Service) cloudMediaEffectiveInputsFromResolvedAssembly(assembly *cloudResolvedAssembly) (*cloudMediaEffectiveInputs, error) {
	if s == nil || assembly == nil || assembly.RequestKind != cloudResolvedRequestMedia {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if err := validateCloudResolvedAssembly(assembly); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	implementation, err := assembly.implementationProto()
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	cloudTarget, err := assembly.cloudTargetProto()
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	defaults, err := assembly.defaultsProto()
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	request := &runtimev1.SubmitScenarioJobRequest{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request, request); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	provider := strings.TrimSpace(cloudTarget.GetProvider())
	modelID := strings.TrimSpace(cloudTarget.GetModelId())
	wireDialect := strings.TrimSpace(cloudTarget.GetWireDialect())
	if !connector.IsCloudDialect(assembly.CapabilityContract, wireDialect) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	providerBindingID := strings.TrimSpace(cloudTarget.GetProviderBindingId())
	connectorRecord := connectorRecordWithCredentialCustody(cloneConnectorRecord(assembly.Connector), assembly.CredentialCustodyRef)
	voiceTarget := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID:       connectorRecord.ConnectorID,
		ProviderModelID:   modelID,
		Provider:          provider,
		ProviderBindingID: providerBindingID,
	}}
	clonedAssembly, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	jobID, _ := connector.JobIDForCredentialCustodyRef(assembly.CredentialCustodyRef)
	target := remoteexecution.CloudDialectTarget{
		ProviderID: provider,
		ModelID:    modelID,
		Dialect:    wireDialect,
		BindingID:  providerBindingID,
		Capability: assembly.CapabilityContract,
		Quirks:     clonedAssembly.Quirks.Clone(),
	}
	return &cloudMediaEffectiveInputs{
		implementation: implementation, cloudTarget: cloudTarget,
		wireDialect: wireDialect, providerBindingID: providerBindingID,
		target: target, voiceTarget: voiceTarget,
		connector: connectorRecord, defaults: defaults, request: request,
		streamBehavior: assembly.MediaStreamMode,
		traceID:        assembly.TraceID, appID: assembly.AppID,
		accountID: assembly.AccountID, jobID: jobID, resolvedAssembly: clonedAssembly,
	}, nil
}

func (s *Service) resolveCloudMediaConsumerIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead, capabilityContract string) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilityContract)
	return intent, err
}

func (s *Service) openCloudMediaResolvedInputs(effective *cloudMediaEffectiveInputs) (mediacustody.ResolvedMedia, bool, error) {
	if effective == nil {
		return mediacustody.NewEmptyCapturedSet(), true, nil
	}
	if effective.capturedMedia != nil {
		return effective.capturedMedia, false, nil
	}
	if effective.resolvedAssembly != nil && len(effective.resolvedAssembly.Inputs) > 0 {
		jobID := strings.TrimSpace(effective.jobID)
		if jobID == "" && strings.TrimSpace(effective.connector.CredentialCustodyRef) != "" {
			if derived, err := connector.JobIDForCredentialCustodyRef(effective.connector.CredentialCustodyRef); err == nil {
				jobID = derived
			}
		}
		if jobID == "" {
			return nil, false, fmt.Errorf("Cloud media job identity is missing for JobBodyStore rehydration")
		}
		owner := s.runtimeArtifactOwnerForJob(jobID, effective.request.GetHead())
		media, err := s.openResolvedAssemblyMedia(jobID, effective.wireDialect, effective.resolvedAssembly.Inputs, owner)
		if err != nil {
			return nil, false, err
		}
		return media, true, nil
	}
	return mediacustody.NewEmptyCapturedSet(), true, nil
}

func (s *Service) executeCapturedCloudMedia(ctx context.Context, effective *cloudMediaEffectiveInputs) (finiteMediaResult, error) {
	if s == nil || effective == nil || effective.request == nil || s.remoteMediaHost == nil {
		return finiteMediaResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	media, shouldClose, err := s.openCloudMediaResolvedInputs(effective)
	if err != nil {
		return finiteMediaResult{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "Cloud captured media input could not be rehydrated from JobBodyStore",
		})
	}
	if shouldClose {
		defer func() { _ = media.Close() }()
	}

	if effective.jobID != "" {
		ctx = remoteexecution.WithInputCleanupObserver(ctx, func(result nimillm.InputCleanupResult) error {
			return s.scenarioJobs.recordInputCleanup(effective.jobID, result)
		})
		ctx = nimillm.WithStagedInputRecorder(ctx, s.relayInputRecorder(effective.jobID))
	}

	audit := effective.dispatchAudit()
	switch effective.request.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		imgReq := buildCloudImageRequest(effective.request.GetSpec().GetImageGenerate())
		return s.remoteMediaHost.ExecuteImage(ctx, effective.connector, effective.target, imgReq, media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return s.remoteMediaHost.ExecuteVisualJob(ctx, effective.connector, effective.target, effective.request.GetSpec(), media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		vidReq := buildCloudVideoDialectRequest(effective.request.GetSpec().GetVideoGenerate())
		vidReq.PikaUploadRecorder = effective.pikaUploadRecorder
		vidReq.RecordRelayInput = s.relayInputRecorder(effective.jobID)
		return s.remoteMediaHost.ExecuteVideo(ctx, effective.connector, effective.target, vidReq, media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		worldReq := buildCloudWorldDialectRequest(effective.request.GetSpec().GetWorldGenerate())
		return s.remoteMediaHost.ExecuteWorld(ctx, effective.connector, effective.target, worldReq, media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		extensions := nimillm.ScenarioExtensionPayloadForType(effective.request.GetScenarioType(), effective.request.GetExtensions())
		speechReq := buildCloudSpeechDialectRequest(effective.request.GetSpec().GetSpeechSynthesize(), extensions)
		return s.remoteMediaHost.ExecuteSpeech(ctx, effective.connector, effective.target, speechReq, media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		sttReq := buildCloudTranscribeDialectRequest(effective.request.GetSpec().GetSpeechTranscribe())
		return s.remoteMediaHost.ExecuteTranscribe(ctx, effective.connector, effective.target, sttReq, media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		var musicSurface nimillm.WireSurface
		if base, resolveErr := connector.CloudDialectRegistry().Resolve(effective.wireDialect, aicapabilities.MusicGenerate); resolveErr == nil && base != nil {
			musicSurface = base.Surface(effective.target.Quirks.Clone())
		}
		musicReq := buildCloudMusicDialectRequest(effective.request.GetSpec().GetMusicGenerate(), musicSurface)
		return s.remoteMediaHost.ExecuteMusic(ctx, effective.connector, effective.target, musicReq, media, audit)
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		sfxReq := buildCloudSoundEffectDialectRequest(effective.request.GetSpec().GetSoundEffectGenerate())
		return s.remoteMediaHost.ExecuteSoundEffect(ctx, effective.connector, effective.target, sfxReq, audit)
	default:
		return finiteMediaResult{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

func (s *Service) streamCapturedCloudSpeech(
	ctx context.Context,
	effective *cloudMediaEffectiveInputs,
	onChunk func(remoteexecution.MediaStreamChunk) error,
) (finiteMediaResult, error) {
	if s == nil || effective == nil || effective.request == nil || s.remoteMediaHost == nil || onChunk == nil {
		return finiteMediaResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if _, isProviderHost := s.remoteMediaHost.(*remoteexecution.ProviderMediaHost); !isProviderHost {
		remoteexecution.NotifyImmediateDispatch(ctx)
	}
	extensions := nimillm.ScenarioExtensionPayloadForType(effective.request.GetScenarioType(), effective.request.GetExtensions())
	speechReq := buildCloudSpeechDialectRequest(effective.request.GetSpec().GetSpeechSynthesize(), extensions)
	emptyMedia := mediacustody.NewEmptyCapturedSet()
	defer func() { _ = emptyMedia.Close() }()
	return s.remoteMediaHost.StreamSpeech(ctx, effective.connector, effective.target, speechReq, emptyMedia, func(chunk remoteexecution.MediaStreamChunk) error {
		if len(chunk.Bytes) == 0 {
			return nil
		}
		return onChunk(chunk)
	}, effective.dispatchAudit())
}

func buildCloudVideoDialectRequest(spec *runtimev1.VideoGenerateScenarioSpec) *nimillm.VideoRequest {
	req := &nimillm.VideoRequest{
		Prompt:         spec.GetPrompt(),
		NegativePrompt: spec.GetNegativePrompt(),
		Mode:           videoModeCatalogToken(spec.GetMode()),
	}
	if opts := spec.GetOptions(); opts != nil {
		req.Resolution = opts.GetResolution()
		req.AspectRatio = opts.GetRatio()
		if opts.DurationSeconds != nil {
			v := opts.GetDurationSeconds()
			req.DurationSec = &v
		}
		if opts.Fps != nil {
			v := opts.GetFps()
			req.FPS = &v
		}
		if opts.Seed != nil {
			v := opts.GetSeed()
			req.Seed = &v
		}
		if opts.GenerateAudio != nil {
			v := opts.GetGenerateAudio()
			req.GenerateAudio = &v
		}
		if opts.CameraFixed != nil {
			v := opts.GetCameraFixed()
			req.CameraFixed = &v
		}
		req.ReturnLastFrame = opts.GetReturnLastFrame()
		extra := map[string]string{}
		if opts.Frames != nil {
			extra["frames"] = strconv.FormatInt(int64(opts.GetFrames()), 10)
		}
		if opts.Watermark != nil {
			extra["watermark"] = strconv.FormatBool(opts.GetWatermark())
		}
		if opts.Draft != nil {
			extra["draft"] = strconv.FormatBool(opts.GetDraft())
		}
		if tier := strings.TrimSpace(opts.GetServiceTier()); tier != "" {
			extra["service_tier"] = tier
		}
		if exp := opts.GetExecutionExpiresAfterSeconds(); exp > 0 {
			extra["execution_expires_after_sec"] = strconv.FormatInt(int64(exp), 10)
		}
		if len(extra) > 0 {
			req.Options = extra
		}
	}
	return req
}

func buildCloudWorldDialectRequest(spec *runtimev1.WorldGenerateScenarioSpec) *nimillm.WorldRequest {
	req := &nimillm.WorldRequest{
		Prompt:      spec.GetTextPrompt(),
		DisplayName: spec.GetDisplayName(),
		Tags:        append([]string(nil), spec.GetTags()...),
	}
	if spec.GetSeed() != 0 {
		v := int64(spec.GetSeed())
		req.Seed = &v
	}
	for _, item := range spec.GetInputs() {
		if item == nil || item.GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE {
			continue
		}
		if proj := item.GetAttributes().GetWorldProjection(); proj == runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_EQUIRECTANGULAR_360 {
			req.Options = map[string]string{"projection": "equirectangular_360"}
			break
		}
	}
	return req
}

func buildCloudSpeechDialectRequest(spec *runtimev1.SpeechSynthesizeScenarioSpec, extensions map[string]any) *nimillm.SpeechRequest {
	req := &nimillm.SpeechRequest{
		Text:         spec.GetText(),
		Language:     spec.GetLanguage(),
		AudioFormat:  spec.GetAudioFormat(),
		SampleRateHz: spec.GetSampleRateHz(),
		Emotion:      spec.GetEmotion(),
		Speed:        spec.Speed,
		Pitch:        spec.Pitch,
		Volume:       spec.Volume,
	}
	if vr := spec.GetVoiceRef(); vr != nil {
		req.VoiceRefKind = vr.GetKind()
		switch vr.GetKind() {
		case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET:
			req.VoiceRef = vr.GetPresetVoiceId()
		case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF:
			req.VoiceRef = vr.GetProviderVoiceRef()
		case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET:
			req.VoiceRef = vr.GetVoiceAssetId()
		}
	}
	switch spec.GetTimingMode() {
	case runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_WORD:
		req.TimingMode = "word"
	case runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_CHAR:
		req.TimingMode = "char"
	}
	if len(extensions) > 0 {
		opts := make(map[string]string, len(extensions))
		for k, v := range extensions {
			key := strings.TrimSpace(k)
			if key == "" || v == nil {
				continue
			}
			val := strings.TrimSpace(fmt.Sprint(v))
			if val == "" {
				continue
			}
			if key == "instructions" && req.Instructions == "" {
				req.Instructions = val
			}
			opts[key] = val
		}
		if len(opts) > 0 {
			req.Options = opts
		}
	}
	return req
}

func buildCloudTranscribeDialectRequest(spec *runtimev1.SpeechTranscribeScenarioSpec) *nimillm.TranscribeRequest {
	req := &nimillm.TranscribeRequest{
		Language:       spec.GetLanguage(),
		Prompt:         spec.GetPrompt(),
		ResponseFormat: spec.GetResponseFormat(),
		Diarize:        spec.GetDiarization(),
	}
	if spec.GetTimestamps() {
		req.TimestampGranularities = []string{"word", "segment"}
	}
	if spec.SpeakerCount != nil && spec.GetSpeakerCount() > 0 {
		req.Options = map[string]string{"speaker_count": strconv.FormatInt(int64(spec.GetSpeakerCount()), 10)}
	}
	return req
}

func buildCloudMusicDialectRequest(spec *runtimev1.MusicGenerateScenarioSpec, surface nimillm.WireSurface) *nimillm.MusicRequest {
	req := &nimillm.MusicRequest{
		Prompt:         spec.GetPrompt(),
		NegativePrompt: spec.GetNegativePrompt(),
		Lyrics:         spec.GetLyrics(),
		Style:          spec.GetStyle(),
		Title:          spec.GetTitle(),
		Instrumental:   spec.GetInstrumental(),
	}
	if spec.GetDurationSeconds() > 0 && surface.MusicDuration != nil && surface.MusicDuration.SendsDurationWire {
		v := spec.GetDurationSeconds()
		req.DurationSec = &v
	}
	if spec.Seed != nil {
		v := int64(spec.GetSeed())
		req.Seed = &v
	}
	return req
}

func validateCloudSpeechSpecAgainstSurface(wireDialect string, surface nimillm.WireSurface, spec *runtimev1.SpeechSynthesizeScenarioSpec, extensions []*runtimev1.ScenarioExtension) error {
	if spec == nil {
		return nil
	}
	if spec.Speed != nil && !surface.SupportsField("speed") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.Pitch != nil {
		if !surface.SupportsField("pitch") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if wireDialect == nimillm.DialectMiniMaxTTS && math.Trunc(float64(spec.GetPitch())) != float64(spec.GetPitch()) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if spec.Volume != nil && !surface.SupportsField("volume") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetEmotion()) != "" && !surface.SupportsField("emotion") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	timing := spec.GetTimingMode()
	if timing != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_UNSPECIFIED && timing != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE && !surface.SupportsField("timing_mode") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	for _, ext := range extensions {
		if ext == nil || strings.TrimSpace(ext.GetNamespace()) == "" {
			continue
		}
		if ext.GetNamespace() == "nimi.scenario.speech_synthesize.request" {
			if !surface.SupportsField("instructions") && !surface.SupportsField("options") {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
		}
	}
	return nil
}

func validateCloudTranscribeSpecAgainstSurface(surface nimillm.WireSurface, spec *runtimev1.SpeechTranscribeScenarioSpec) error {
	if spec == nil {
		return nil
	}
	if spec.GetTimestamps() && !surface.SupportsField("timestamp_granularities") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.GetDiarization() && !surface.SupportsField("diarize") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetPrompt()) != "" && !surface.SupportsField("prompt") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetResponseFormat()) != "" && !surface.SupportsField("response_format") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return nil
}

func validateCloudMusicSpecAgainstSurface(surface nimillm.WireSurface, spec *runtimev1.MusicGenerateScenarioSpec) error {
	if spec == nil {
		return nil
	}
	if spec.GetDurationSeconds() > 0 && !surface.SupportsField("duration_sec") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetLyrics()) != "" && !surface.SupportsField("lyrics") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetStyle()) != "" && !surface.SupportsField("style") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetTitle()) != "" && !surface.SupportsField("title") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if strings.TrimSpace(spec.GetNegativePrompt()) != "" && !surface.SupportsField("negative_prompt") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.Seed != nil && !surface.SupportsField("seed") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.GetInstrumental() && !surface.SupportsField("instrumental") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return nil
}

func buildCloudSoundEffectDialectRequest(spec *runtimev1.SoundEffectGenerateScenarioSpec) *nimillm.SoundEffectRequest {
	req := &nimillm.SoundEffectRequest{
		TimingCues: spec.GetTimingCues(),
		Prompt:     spec.GetPrompt(),
		Loop:       spec.GetLoop(),
	}
	if spec.DurationSeconds != nil {
		v := float32(spec.GetDurationSeconds())
		req.DurationSec = &v
	}
	if spec.PromptInfluence != nil {
		v := float32(spec.GetPromptInfluence())
		req.PromptInfluence = &v
	}
	return req
}

func (s *Service) auditCloudMediaCapture(effective *cloudMediaEffectiveInputs) error {
	if s == nil || s.audit == nil || effective == nil || effective.request == nil {
		return nil
	}
	requestRaw, err := proto.MarshalOptions{Deterministic: true}.Marshal(effective.request)
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	requestDigest := sha256.Sum256(requestRaw)
	defaults := map[string]any{}
	if effective.defaults != nil {
		defaults = effective.defaults.AsMap()
	}
	target := cloudTargetAuditMap(effective.cloudTarget)
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":       "cloud",
		"capability_contract":   effective.capabilityContract(),
		"implementation_id":     effective.implementation.GetImplementationId(),
		"driver_id":             effective.implementation.GetDriverId(),
		"driver_dialect":        effective.implementation.GetDriverDialect(),
		"wire_dialect":          effective.wireDialect,
		"provider_model_target": target,
		"connector_id":          effective.connector.ConnectorID,
		"defaults":              defaults,
		"request_sha256":        "sha256:" + hex.EncodeToString(requestDigest[:]),
		"request_size_bytes":    len(requestRaw),
		"scenario_type":         effective.request.GetScenarioType().String(),
		"stream_mode":           effective.streamMode(),
		"remote_execution_host": remoteexecution.ProviderHTTPMediaHostID,
		"remote_dispatch_state": "captured",
		"secret_material":       "absent",
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if err := s.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId:         effective.appID,
		SubjectUserId: effective.accountID,
		Domain:        "runtime.ai",
		Operation:     "cloud.media.composition.capture",
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       effective.traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write cloud media composition audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}
