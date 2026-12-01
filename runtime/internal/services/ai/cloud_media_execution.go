package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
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
	implementation   *runtimev1.CapabilityImplementationIdentity
	rawTarget        *structpb.Struct
	target           capabilitydriver.CloudMediaTarget
	catalogTarget    *nimillm.RemoteTarget
	voiceTarget      *runtimeidentity.Target
	connector        connector.ConnectorRecord
	defaults         *structpb.Struct
	request          *runtimev1.SubmitScenarioJobRequest
	mapped           *capabilitydriver.CloudMediaMappedRequest
	driver           capabilitydriver.CloudMediaDriver
	traceID          string
	appID            string
	accountID        string
	resolvedAssembly *cloudResolvedAssembly
}

type cloudMediaRouteComposition struct {
	intent    executionintent.Intent
	driver    capabilitydriver.CloudMediaDriver
	target    capabilitydriver.CloudMediaTarget
	connector connector.ConnectorRecord
	binding   *connector.RemoteModelCatalogBinding
	appID     string
	accountID string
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
	if !intent.IsAIConfigCloud() || intent.CapabilityContract != capabilityContract || s.cloudMediaDrivers == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	driver, target, err := s.cloudMediaDrivers.Resolve(
		capabilitydriver.IdentityFromProto(intent.CloudImplementation),
		intent.ProviderModelTarget,
		capabilityContract,
	)
	if err != nil {
		return nil, cloudMediaDriverError(capabilityContract, err)
	}
	if target.RemoteModelCatalogID() == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	accountID := scenarioTargetSubjectUserID(ctx, head)
	connectorRecord, binding, err := connector.ResolveExactAccountConnectorBinding(
		s.connStore,
		s.speechCatalog,
		accountID,
		connector.RemoteModelCatalogRef{
			ConnectorID:          intent.ConnectorRef,
			RemoteModelCatalogID: target.RemoteModelCatalogID(),
			ProviderModelID:      target.ProviderModelID(),
			Provider:             target.Provider(),
		},
	)
	if err != nil {
		return nil, err
	}
	if binding == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, binding); err != nil {
		return nil, err
	}
	return &cloudMediaRouteComposition{
		intent: intent, driver: driver, target: target,
		connector: connectorRecord, binding: binding,
		appID: strings.TrimSpace(head.GetAppId()), accountID: accountID,
	}, nil
}

func (input *cloudMediaEffectiveInputs) release() {
	if input == nil {
		return
	}
	input.implementation = nil
	input.rawTarget = nil
	input.target = capabilitydriver.CloudMediaTarget{}
	input.catalogTarget = nil
	input.voiceTarget = nil
	input.connector = connector.ConnectorRecord{}
	input.defaults = nil
	input.request = nil
	input.mapped = nil
	input.driver = nil
	input.resolvedAssembly = nil
}

func (input *cloudMediaEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	return input.target.ProviderModelID()
}

func (input *cloudMediaEffectiveInputs) streamMode() capabilitydriver.CloudMediaStreamMode {
	if input == nil || input.mapped == nil {
		return capabilitydriver.CloudMediaStreamNone
	}
	return input.mapped.StreamMode()
}

func (input *cloudMediaEffectiveInputs) dispatchAudit() remoteexecution.MediaDispatchAudit {
	if input == nil {
		return remoteexecution.MediaDispatchAudit{}
	}
	return remoteexecution.MediaDispatchAudit{
		AppID:                input.appID,
		AccountID:            input.accountID,
		TraceID:              input.traceID,
		CapabilityContract:   input.target.CapabilityContract(),
		ImplementationID:     input.implementation.GetImplementationId(),
		DriverID:             input.implementation.GetDriverId(),
		DriverDialect:        input.implementation.GetDriverDialect(),
		ConnectorID:          input.connector.ConnectorID,
		Provider:             input.target.Provider(),
		ProviderModelID:      input.target.ProviderModelID(),
		RemoteModelCatalogID: input.target.RemoteModelCatalogID(),
		Region:               input.target.Region(),
	}
}

// captureCloudMediaEffectiveInputs is the r006 fixation point for all admitted
// Cloud media modalities. The graph returned from this function is immutable,
// cloned, and credential-free. Connector secrets are opened only later by the
// Remote ExecutionHost dispatch.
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
	driver := composition.driver
	target := composition.target
	if cloudImageHasLocalOnlyInput(request) && !(target.Provider() == "stability" && capabilitydriver.StabilityImageReferenceSupported(target.ProviderModelID())) && !(composition.target.Provider() == "ideogram" && composition.target.ProviderModelID() == capabilitydriver.Ideogram45Model) && !capabilitydriver.SupportsGPTImageOwnedInputs(composition.target.Provider(), composition.target.ProviderModelID()) {
		return nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{
			Message: "Cloud media execution does not support image masks or Local image strength",
		})
	}
	accountID := composition.accountID
	connectorRecord := composition.connector
	binding := composition.binding

	// Catalog validation consumes only safe connector/config identities. It
	// performs no provider probe and carries no endpoint or credential.
	safeTarget := &nimillm.RemoteTarget{
		ProviderType:         target.Provider(),
		ProviderModelID:      target.ProviderModelID(),
		RemoteModelCatalogID: target.RemoteModelCatalogID(),
		ConnectorID:          connectorRecord.ConnectorID,
	}
	applyRemoteModelCatalogBinding(safeTarget, binding)
	voiceTarget := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID:          connectorRecord.ConnectorID,
		RemoteModelCatalogID: target.RemoteModelCatalogID(),
		ProviderModelID:      target.ProviderModelID(),
		Provider:             target.Provider(),
	}}
	if !voiceTarget.Valid() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	effectiveRequest := cloneSubmitScenarioJobRequest(request)
	if effectiveRequest == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	effectiveRequest.Head = cloneScenarioHead(effectiveRequest.GetHead())
	effectiveRequest.Head.AppId = composition.appID
	effectiveRequest.Head.SubjectUserId = accountID
	effectiveRequest.ExecutionMode = mode
	if effectiveRequest.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE {
		effectiveSpec, resolveErr := s.resolveSynthesizeSpeechSpecVoiceRefForTarget(
			ctx,
			head,
			voiceTarget,
			effectiveRequest.GetSpec().GetSpeechSynthesize(),
		)
		if resolveErr != nil {
			return nil, resolveErr
		}
		effectiveRequest.Spec.Spec = &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: effectiveSpec}
	}

	streamMode := capabilitydriver.CloudMediaStreamNone
	if mode == runtimev1.ExecutionMode_EXECUTION_MODE_STREAM {
		if effectiveRequest.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		native, streamErr := s.speechSynthesizeRouteSupportsNativeStreamTTS(ctx, target.ProviderModelID(), safeTarget, s.cloudTextProvider)
		if streamErr != nil {
			return nil, streamErr
		}
		streamMode = capabilitydriver.CloudMediaStreamSimulated
		if native {
			streamMode = capabilitydriver.CloudMediaStreamNative
		}
	}
	mapped, err := driver.MapRequest(target, effectiveRequest, intent.Defaults, streamMode)
	if err != nil {
		return nil, cloudMediaDriverError(capabilityContract, err)
	}
	effectiveRequest = mapped.Request()
	if target.Provider() == "openai" && effectiveRequest.GetSpec().GetImageGenerate().GetOutputFormat() == "svg" {
		if !connector.ValidSVGAuthor(connectorRecord.SVGAuthor) {
			return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{Message: "SVG output requires an explicitly configured author model", ActionHint: "configure_svg_author"})
		}
		_, _, err := connector.ValidateAIConfigCloudSelection(s.connStore, s.speechCatalog, accountID, "text.generate", &runtimev1.CapabilityImplementationIdentity{ImplementationId: "openai", DriverId: "nimillm", DriverDialect: "openai"}, connector.RemoteModelCatalogRef{ConnectorID: connectorRecord.ConnectorID, Provider: "openai", ProviderModelID: connectorRecord.SVGAuthor.ProviderModelID, RemoteModelCatalogID: connectorRecord.SVGAuthor.RemoteModelCatalogID})
		if err != nil {
			return nil, err
		}
	}
	if target.Provider() == "dashscope" && nimillm.AlibabaVideoRequiresOSS(effectiveRequest.GetSpec().GetVideoGenerate()) && connectorRecord.MediaStorage == nil {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_NOT_CONFIGURED, grpcerr.ReasonOptions{Message: "Owned audio or video references require configured OSS media storage", ActionHint: "configure_oss_media_storage"})
	}
	var videoImages []nimillm.CloudVideoMediaReference
	if cloudVideoHasArtifactReference(effectiveRequest) {
		capturedBytes := 0
		for index, item := range effectiveRequest.GetSpec().GetVideoGenerate().GetContent() {
			if item.GetType() != runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_ARTIFACT_REF {
				continue
			}
			id := item.GetArtifactRef().GetArtifactId()
			mediaKind, byteLimit := "image/", int64(32<<20)
			if item.GetRole() == runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_AUDIO {
				mediaKind, byteLimit = "audio/", 15_000_000
			} else if item.GetRole() == runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_VIDEO {
				mediaKind = "video/"
			}
			payload, mimeType, captureErr := s.resolveOwnedMediaArtifactBytes(ctx, effectiveRequest.GetHead(), id, mediaKind, byteLimit)
			if captureErr != nil {
				return nil, captureErr
			}
			capturedBytes += len(payload)
			if (target.Provider() == "dashscope" || target.Provider() == "volcengine" || target.Provider() == "minimax") && capturedBytes > 64_000_000 {
				return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
			}
			digest := sha256.Sum256(payload)
			videoImages = append(videoImages, nimillm.CloudVideoMediaReference{ContentIndex: index, Reference: nimillm.CapturedMediaReference{ArtifactID: id, MIMEType: mimeType, SHA256: hex.EncodeToString(digest[:]), Bytes: payload}})
		}
		if err := nimillm.ValidateCloudVideoMediaReferences(target.Provider(), target.ProviderModelID(), effectiveRequest.GetSpec().GetVideoGenerate(), videoImages); err != nil {
			return nil, err
		}
	}
	if effectiveRequest.GetSpec().GetWorldGenerate() != nil {
		if err := nimillm.ValidateCloudWorldRequestFields(target.Provider(), effectiveRequest.GetSpec().GetWorldGenerate()); err != nil {
			return nil, err
		}
	}
	// @nimi-authority: rule.nimi.runtime.ai-provider.gemini-owned-image-reference
	var orderedImageReferences []nimillm.CapturedMediaReference
	if spec := effectiveRequest.GetSpec().GetImageGenerate(); len(spec.GetReferenceImageArtifactIds()) > 0 {
		// The native JSON request includes base64 for every image. Bound custody reads cumulatively.
		remaining := int64(nimillm.GeminiImagePayloadMaxBytes / 4 * 3)
		for _, id := range spec.GetReferenceImageArtifactIds() {
			payload, mimeType, err := s.resolveOwnedMediaArtifactBytes(ctx, effectiveRequest.GetHead(), id, "image/", remaining)
			if err != nil {
				return nil, err
			}
			remaining -= int64(len(payload))
			digest := sha256.Sum256(payload)
			orderedImageReferences = append(orderedImageReferences, nimillm.CapturedMediaReference{
				ArtifactID: id, MIMEType: mimeType, Bytes: payload, SHA256: hex.EncodeToString(digest[:]),
			})
		}
		if err := nimillm.ValidateGeminiOwnedImageSet(spec, orderedImageReferences); err != nil {
			return nil, err
		}
	}
	var imageReference *nimillm.CapturedMediaReference
	if spec := effectiveRequest.GetSpec().GetImageGenerate(); spec != nil && spec.GetReferenceImageArtifactId() != "" {
		payload, mimeType, captureErr := s.resolveOwnedMediaArtifactBytes(ctx, effectiveRequest.GetHead(), spec.GetReferenceImageArtifactId(), "image/", 32<<20)
		if captureErr != nil {
			return nil, captureErr
		}
		digest := sha256.Sum256(payload)
		imageReference = &nimillm.CapturedMediaReference{
			ArtifactID: spec.GetReferenceImageArtifactId(), MIMEType: mimeType,
			Bytes: payload, SHA256: hex.EncodeToString(digest[:]),
		}
		if captureErr := nimillm.ValidateCloudImageReferenceRequest(target.Provider(), target.ProviderModelID(), spec, imageReference); captureErr != nil {
			return nil, captureErr
		}
	}
	var imageMask *nimillm.CapturedMediaReference
	if spec := effectiveRequest.GetSpec().GetImageGenerate(); spec != nil && spec.GetMaskArtifactId() != "" {
		payload, mimeType, captureErr := s.resolveOwnedMediaArtifactBytes(ctx, effectiveRequest.GetHead(), spec.GetMaskArtifactId(), "image/", 25_000_000)
		if captureErr != nil {
			return nil, captureErr
		}
		digest := sha256.Sum256(payload)
		imageMask = &nimillm.CapturedMediaReference{ArtifactID: spec.GetMaskArtifactId(), MIMEType: mimeType, Bytes: payload, SHA256: hex.EncodeToString(digest[:])}
		if captureErr := nimillm.ValidateCloudImageMaskReference(target.Provider(), target.ProviderModelID(), spec, imageReference, imageMask); captureErr != nil {
			return nil, captureErr
		}
	}
	var imageMarkup *nimillm.CapturedMediaReference
	if spec := effectiveRequest.GetSpec().GetImageGenerate(); spec != nil && spec.GetMarkupArtifactId() != "" {
		payload, mimeType, captureErr := s.resolveOwnedMediaArtifactBytes(ctx, effectiveRequest.GetHead(), spec.GetMarkupArtifactId(), "image/", 32<<20)
		if captureErr != nil {
			return nil, captureErr
		}
		digest := sha256.Sum256(payload)
		imageMarkup = &nimillm.CapturedMediaReference{ArtifactID: spec.GetMarkupArtifactId(), MIMEType: mimeType, Bytes: payload, SHA256: hex.EncodeToString(digest[:])}
		if captureErr := nimillm.ValidateCloudImageMarkupReference(target.Provider(), target.ProviderModelID(), spec, imageReference, imageMarkup); captureErr != nil {
			return nil, captureErr
		}
	}
	// @nimi-authority: rule.nimi.runtime.ai-provider.r029
	if spec := effectiveRequest.GetSpec().GetWorldGenerate(); spec != nil && spec.GetImagePrompt() != nil {
		if binding == nil || !slices.Contains(binding.Features, "input.image") {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		artifactID := spec.GetImagePrompt().GetContent().GetArtifactId()
		payload, mimeType, captureErr := s.resolveOwnedMediaArtifactBytes(ctx, effectiveRequest.GetHead(), artifactID, "image/", 32<<20)
		if captureErr != nil {
			return nil, captureErr
		}
		digest := sha256.Sum256(payload)
		imageReference = &nimillm.CapturedMediaReference{ArtifactID: artifactID, MIMEType: mimeType, Bytes: payload, SHA256: hex.EncodeToString(digest[:])}
		if captureErr := nimillm.ValidateCloudWorldImageReference(target.Provider(), spec, imageReference); captureErr != nil {
			return nil, captureErr
		}
	}
	if err := validateSubmitScenarioAsyncJobRequest(effectiveRequest); err != nil {
		return nil, err
	}
	if err := s.validateScenarioCapability(ctx, effectiveRequest, target.ProviderModelID(), safeTarget, s.cloudTextProvider); err != nil {
		return nil, err
	}
	if effectiveRequest.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE {
		// DashScope's native TTS contracts require a voice on the wire. Resolve
		// the omitted choice on the captured effective request only.
		if spec := effectiveRequest.GetSpec().GetSpeechSynthesize(); mapped.Adapter() == capabilitydriver.CloudMediaAdapterAlibabaNative && spec.GetVoiceRef() == nil {
			voices, _, _, err := resolveCatalogVoicesForSubject(ctx, target.ProviderModelID(), safeTarget.ProviderType, s.speechCatalog)
			if err != nil {
				return nil, err
			}
			spec.VoiceRef = &runtimev1.VoiceReference{
				Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
				Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: voices[0].GetVoiceId()},
			}
		}
		if err := validateConnectorTTSModelSupport(
			ctx,
			s.logger,
			request,
			effectiveRequest.GetSpec().GetSpeechSynthesize(),
			target.ProviderModelID(),
			safeTarget,
			nil,
			s.speechCatalog,
		); err != nil {
			return nil, err
		}
	}
	if mapped.Adapter() != capabilitydriver.CloudMediaAdapterStabilityMusic {
		if err := validateCloudMusicGenerationFields(effectiveRequest.GetSpec().GetMusicGenerate(), false, mapped.Adapter() == capabilitydriver.CloudMediaAdapterElevenLabsMusic); err != nil {
			return nil, err
		}
	}
	if effectiveRequest.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE {
		// Generated music is stored as canonical audio, so the codec is checked
		// before the provider is paid for output that could not be kept.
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
	}
	if speech := effectiveRequest.GetSpec().GetSpeechSynthesize(); speech != nil && (speech.GetIdentityAudio() != nil || speech.GetPerformanceAudio() != nil) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	var musicReference *nimillm.MusicReferenceAudio
	if music := effectiveRequest.GetSpec().GetMusicGenerate(); music != nil && music.GetAudioReference() != nil {
		musicReference, err = s.captureCloudMusicReference(ctx, effectiveRequest.GetHead(), music.GetAudioReference())
		if err != nil {
			return nil, err
		}
		if target.Provider() == "stability" {
			if err := nimillm.ValidateStabilityMusicReference(target.ProviderModelID(), musicReference); err != nil {
				return nil, err
			}
		}
	}

	var musicVideo *nimillm.MusicReferenceVideo
	if music := effectiveRequest.GetSpec().GetMusicGenerate(); music != nil && music.GetVideoReference() != nil {
		musicVideo, err = s.captureMusicVideoReference(ctx, effectiveRequest.GetHead(), music.GetVideoReference(), music.GetDurationSeconds())
		if err != nil {
			return nil, err
		}
	}
	implementation, _ := proto.Clone(intent.CloudImplementation).(*runtimev1.CapabilityImplementationIdentity)
	rawTarget, _ := proto.Clone(intent.ProviderModelTarget).(*structpb.Struct)
	defaults, _ := proto.Clone(intent.Defaults).(*structpb.Struct)
	effective := &cloudMediaEffectiveInputs{
		implementation: implementation,
		rawTarget:      rawTarget,
		target:         target,
		catalogTarget:  safeTarget,
		voiceTarget:    voiceTarget.Clone(),
		connector:      connectorRecord,
		defaults:       defaults,
		request:        effectiveRequest,
		mapped:         mapped,
		driver:         driver,
		traceID:        ulid.Make().String(),
		appID:          composition.appID,
		accountID:      accountID,
	}
	effective.resolvedAssembly, err = newCloudResolvedAssembly(
		cloudResolvedRequestMedia, capabilityContract, implementation, rawTarget, connectorRecord,
		defaults, effectiveRequest, mode, streamMode, effective.traceID, effective.appID, effective.accountID, nil,
	)
	if err != nil {
		effective.release()
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "Cloud ResolvedAssembly capture failed"})
	}
	effective.resolvedAssembly.MusicReference = musicReference
	effective.resolvedAssembly.MusicVideoReference = musicVideo
	effective.resolvedAssembly.ImageReference = imageReference
	effective.resolvedAssembly.OrderedImageReferences = orderedImageReferences
	effective.resolvedAssembly.ImageMaskReference = imageMask
	effective.resolvedAssembly.ImageMarkupReference = imageMarkup
	effective.resolvedAssembly.VideoMediaReferences = videoImages
	if err := s.auditCloudMediaCapture(effective); err != nil {
		effective.release()
		return nil, err
	}
	return effective, nil
}

func (s *Service) cloudMediaEffectiveInputsFromResolvedAssembly(assembly *cloudResolvedAssembly) (*cloudMediaEffectiveInputs, error) {
	if s == nil || assembly == nil || assembly.RequestKind != cloudResolvedRequestMedia || s.cloudMediaDrivers == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if err := validateCloudResolvedAssembly(assembly); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	implementation, err := assembly.implementationProto()
	if err != nil {
		return nil, cloudMediaDriverError(assembly.CapabilityContract, err)
	}
	rawTarget, err := assembly.providerTargetProto()
	if err != nil {
		return nil, cloudMediaDriverError(assembly.CapabilityContract, err)
	}
	defaults, err := assembly.defaultsProto()
	if err != nil {
		return nil, cloudMediaDriverError(assembly.CapabilityContract, err)
	}
	request := &runtimev1.SubmitScenarioJobRequest{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request, request); err != nil {
		return nil, cloudMediaDriverError(assembly.CapabilityContract, err)
	}
	driver, target, err := s.cloudMediaDrivers.Resolve(capabilitydriver.IdentityFromProto(implementation), rawTarget, assembly.CapabilityContract)
	if err != nil {
		return nil, cloudMediaDriverError(assembly.CapabilityContract, err)
	}
	mapped, err := driver.MapRequest(target, request, defaults, assembly.MediaStreamMode)
	if err != nil {
		return nil, cloudMediaDriverError(assembly.CapabilityContract, err)
	}
	connectorRecord := connectorRecordWithCredentialCustody(cloneConnectorRecord(assembly.Connector), assembly.CredentialCustodyRef)
	safeTarget := &nimillm.RemoteTarget{
		ProviderType: target.Provider(), ProviderModelID: target.ProviderModelID(),
		RemoteModelCatalogID: target.RemoteModelCatalogID(), ConnectorID: connectorRecord.ConnectorID,
	}
	voiceTarget := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID: connectorRecord.ConnectorID, RemoteModelCatalogID: target.RemoteModelCatalogID(),
		ProviderModelID: target.ProviderModelID(), Provider: target.Provider(),
	}}
	clonedAssembly, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	return &cloudMediaEffectiveInputs{
		implementation: implementation, rawTarget: rawTarget, target: target, catalogTarget: safeTarget,
		voiceTarget: voiceTarget, connector: connectorRecord, defaults: defaults, request: mapped.Request(),
		mapped: mapped, driver: driver, traceID: assembly.TraceID, appID: assembly.AppID,
		accountID: assembly.AccountID, resolvedAssembly: clonedAssembly,
	}, nil
}

func cloudVideoHasArtifactReference(request *runtimev1.SubmitScenarioJobRequest) bool {
	if request == nil || request.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE {
		return false
	}
	for _, item := range request.GetSpec().GetVideoGenerate().GetContent() {
		if item != nil && item.GetType() == runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_ARTIFACT_REF {
			return true
		}
	}
	return false
}

func cloudImageHasLocalOnlyInput(request *runtimev1.SubmitScenarioJobRequest) bool {
	if request == nil || request.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE {
		return false
	}
	spec := request.GetSpec().GetImageGenerate()
	return strings.TrimSpace(spec.GetMaskArtifactId()) != "" || spec.Strength != nil
}

func (s *Service) speechSynthesizeRouteSupportsNativeStreamTTS(
	ctx context.Context,
	modelResolved string,
	remoteTarget *nimillm.RemoteTarget,
	_ provider,
) (bool, error) {
	if s == nil || s.speechCatalog == nil || remoteTarget == nil {
		return false, nil
	}
	model, err := s.speechCatalog.ResolveModelEntryForSubject(
		catalogSubjectUserIDFromContext(ctx),
		strings.TrimSpace(remoteTarget.ProviderType),
		strings.TrimSpace(modelResolved),
	)
	if err != nil {
		if errors.Is(err, catalog.ErrModelNotFound) {
			return false, nil
		}
		return false, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{
			Message: "speech streaming route catalog metadata could not be read",
		})
	}
	return model.VoiceRequestOptions != nil && model.VoiceRequestOptions.SupportsNativeStreamTTS, nil
}

func (s *Service) resolveCloudMediaConsumerIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead, capabilityContract string) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilityContract)
	return intent, err
}

func cloudMediaDriverError(capabilityContract string, err error) error {
	var driverErr *capabilitydriver.CloudInvocationError
	if !errors.As(err, &driverErr) {
		// A Driver that already classified an exact unsupported option keeps
		// that public reason instead of being reported as an internal failure.
		if _, typed := grpcerr.ExtractReasonCode(err); typed {
			return err
		}
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	switch driverErr.Kind {
	case capabilitydriver.CloudInvocationFailureTarget:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, err, grpcerr.ReasonOptions{})
	case capabilitydriver.CloudInvocationFailureRequest:
		reason := runtimev1.ReasonCode_AI_INPUT_INVALID
		switch {
		case capabilityContract == "voice.create":
			reason = runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID
		case capabilityContract == "audio.synthesize":
			reason = runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED
		}
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, reason, err, grpcerr.ReasonOptions{})
	case capabilitydriver.CloudInvocationFailureResponse:
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	default:
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
}

func (s *Service) executeCapturedCloudMedia(ctx context.Context, effective *cloudMediaEffectiveInputs) (capabilitydriver.CloudMediaResult, error) {
	if s == nil || effective == nil || effective.driver == nil || s.remoteMediaHost == nil {
		return capabilitydriver.CloudMediaResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if effective.resolvedAssembly != nil {
		ctx = nimillm.WithMusicReferenceAudio(ctx, effective.resolvedAssembly.MusicReference)
		ctx = nimillm.WithMusicReferenceVideo(ctx, effective.resolvedAssembly.MusicVideoReference)
		ctx = nimillm.WithImageReference(ctx, effective.resolvedAssembly.ImageReference)
		ctx = nimillm.WithOrderedImageReferences(ctx, effective.resolvedAssembly.OrderedImageReferences)
		ctx = nimillm.WithImageMaskReference(ctx, effective.resolvedAssembly.ImageMaskReference)
		ctx = nimillm.WithImageMarkupReference(ctx, effective.resolvedAssembly.ImageMarkupReference)
		ctx = nimillm.WithCloudVideoMediaReferences(ctx, effective.resolvedAssembly.VideoMediaReferences)
	}
	if effective.target.Provider() == "pika" || effective.connector.MediaStorage != nil && nimillm.AlibabaVideoRequiresOSS(effective.request.GetSpec().GetVideoGenerate()) {
		jobID, err := connector.JobIDForCredentialCustodyRef(effective.connector.CredentialCustodyRef)
		if err != nil {
			return capabilitydriver.CloudMediaResult{}, err
		}
		ctx = remoteexecution.WithInputCleanupObserver(ctx, func(result nimillm.InputCleanupResult) error { return s.scenarioJobs.recordInputCleanup(jobID, result) })
	}
	response, err := s.remoteMediaHost.ExecuteMedia(ctx, effective.connector, effective.target, effective.mapped, effective.dispatchAudit())
	if err != nil {
		if errors.Is(err, nimillm.ErrNativeTaskYielded) || errors.Is(err, nimillm.ErrFiniteMediaResultOwned) {
			return capabilitydriver.CloudMediaResult{}, err
		}
		return capabilitydriver.CloudMediaResult{}, effective.driver.NormalizeReason(effective.target, err)
	}
	result, err := effective.driver.NormalizeResponse(response)
	if err != nil {
		return capabilitydriver.CloudMediaResult{}, cloudMediaDriverError(effective.target.CapabilityContract(), err)
	}
	return result, nil
}

func (s *Service) streamCapturedCloudSpeech(
	ctx context.Context,
	effective *cloudMediaEffectiveInputs,
	onChunk func(capabilitydriver.CloudMediaStreamChunk) error,
) (capabilitydriver.CloudMediaResult, error) {
	if s == nil || effective == nil || effective.driver == nil || s.remoteMediaHost == nil || onChunk == nil {
		return capabilitydriver.CloudMediaResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if _, isProviderHost := s.remoteMediaHost.(*remoteexecution.ProviderMediaHost); !isProviderHost {
		remoteexecution.NotifyImmediateDispatch(ctx)
	}
	response, err := s.remoteMediaHost.StreamSpeech(ctx, effective.connector, effective.target, effective.mapped, func(raw capabilitydriver.CloudMediaStreamChunk) error {
		chunk, normalizeErr := effective.driver.NormalizeStreamChunk(raw)
		if normalizeErr != nil {
			if _, ok := grpcerr.ExtractReasonCode(normalizeErr); ok {
				return normalizeErr
			}
			return cloudMediaDriverError(effective.target.CapabilityContract(), normalizeErr)
		}
		if len(chunk.Bytes) == 0 {
			return nil
		}
		return onChunk(chunk)
	}, effective.dispatchAudit())
	if err != nil {
		return capabilitydriver.CloudMediaResult{}, effective.driver.NormalizeReason(effective.target, err)
	}
	result, err := effective.driver.NormalizeResponse(response)
	if err != nil {
		return capabilitydriver.CloudMediaResult{}, cloudMediaDriverError(effective.target.CapabilityContract(), err)
	}
	return result, nil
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
	target := map[string]any{}
	if effective.rawTarget != nil {
		target = effective.rawTarget.AsMap()
	}
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":       "cloud",
		"capability_contract":   effective.target.CapabilityContract(),
		"implementation_id":     effective.implementation.GetImplementationId(),
		"driver_id":             effective.implementation.GetDriverId(),
		"driver_dialect":        effective.implementation.GetDriverDialect(),
		"provider_model_target": target,
		"connector_id":          effective.connector.ConnectorID,
		"defaults":              defaults,
		"request_sha256":        "sha256:" + hex.EncodeToString(requestDigest[:]),
		"request_size_bytes":    len(requestRaw),
		"scenario_type":         effective.request.GetScenarioType().String(),
		"stream_mode":           string(effective.streamMode()),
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
