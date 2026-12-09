package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/nimiplatform/nimi/runtime/internal/videomedia"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/known/structpb"
)

// localVideoEffectiveInputs is a submit-time snapshot. Background execution
// never rereads AIConfig, machine selection, bindings, or request content.
type localVideoEffectiveInputs struct {
	head                   *runtimev1.ScenarioRequestHead
	intent                 executionintent.Intent
	loadoutID              string
	displayName            string
	plan                   *capabilitydriver.VideoInvocationPlan
	effectiveInputIdentity *runtimev1.LoadoutEffectiveInputIdentity
	resolvedAssembly       *localResolvedAssembly
	stagedInputs           []pendingJobBodyInput
}

func (input *localVideoEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	if input.displayName != "" {
		return input.displayName
	}
	return input.loadoutID
}

func (s *Service) captureLocalVideoEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.VideoGenerateScenarioSpec,
) (*localVideoEffectiveInputs, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveLocalVideoConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsLocal() || intent.CapabilityContract != capabilitydriver.StableDiffusionVideoCapabilityContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if !validSelectedVideoExecution(selected) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	if err := requireSelectedFeatures(intent.RequiredFeatures, selected.ConfiguredFeatures); err != nil {
		return nil, err
	}

	capturedSpec, err := normalizeLocalVideoSpec(spec, intent.Defaults)
	if err != nil {
		return nil, err
	}
	resolvedRequest, stagedInputs, err := s.resolveLocalVideoInvocationRequest(ctx, head, capturedSpec)
	if err != nil {
		return nil, err
	}

	identity := capabilitydriver.IdentityFromProto(selected.DriverIdentity)
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.StableDiffusionVideoCapabilityContract, identity)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	videoDriver, ok := driver.(capabilitydriver.VideoInvocationDriver)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	exactBindings := projectInvocationExactBindings(selected.ExactBindings)
	portable, _ := proto.Clone(selected.PortableConfig).(*structpb.Struct)
	plan, err := videoDriver.PlanVideoInvocation(capabilitydriver.VideoInvocationInput{
		LoadoutID:      strings.TrimSpace(selected.LoadoutID),
		PortableConfig: portable, ExactBindings: exactBindings, ExactDependencySources: invocationExactDependencySources(selected.ExactDependencySources), Request: resolvedRequest,
	})
	if err != nil {
		return nil, localVideoInvocationError(err)
	}
	if plan == nil || strings.TrimSpace(plan.ProcessKey()) == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	if s.localVideoHost.load() == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	if err := s.localVideoHost.load().AdmitVideo(plan); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH, err, grpcerr.ReasonOptions{Message: "local video host/package recipe tuple is unsupported"})
	}
	resolvedAssembly, err := localResolvedAssemblyForVideo(selected, resolvedRequest, plan)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local video ResolvedAssembly capture failed"})
	}
	resolvedAssembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	effectiveInputIdentity, err := projectResolvedAssemblyEffectiveInputIdentity(resolvedAssembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local video ResolvedAssembly attribution failed"})
	}
	return &localVideoEffectiveInputs{
		head: cloneScenarioHead(head), intent: executionintent.Clone(intent),
		loadoutID: strings.TrimSpace(selected.LoadoutID), displayName: strings.TrimSpace(selected.DisplayName),
		plan: plan, effectiveInputIdentity: effectiveInputIdentity, resolvedAssembly: resolvedAssembly, stagedInputs: stagedInputs,
	}, nil
}

func (s *Service) localVideoEffectiveInputsFromResolvedAssembly(ctx context.Context, jobID string, assembly *localResolvedAssembly) (*localVideoEffectiveInputs, error) {
	if err := validateLocalResolvedAssembly(assembly); err != nil {
		return nil, err
	}
	if assembly.CapabilityContract != capabilitydriver.StableDiffusionVideoCapabilityContract || assembly.Request.Kind != "video.generate" ||
		assembly.LoadPlan.Kind != "video" || assembly.LoadPlan.Video == nil {
		return nil, fmt.Errorf("local video ResolvedAssembly contract is mismatched")
	}
	request := capabilitydriver.VideoInvocationRequest{}
	if err := decodeScenarioJobStrictJSON(assembly.Request.Payload, &request); err != nil {
		return nil, fmt.Errorf("decode local video ResolvedAssembly request: %w", err)
	}
	if len(request.Inputs) != len(assembly.Inputs) {
		return nil, fmt.Errorf("captured local video input metadata count mismatch")
	}
	for i := range request.Inputs {
		data, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, assembly.Inputs[i])
		if err != nil {
			return nil, fmt.Errorf("rehydrate local video input %d: %w", i, err)
		}
		request.Inputs[i].ImageBytes = data
	}
	portable, err := resolvedAssemblyPortableConfig(assembly)
	if err != nil {
		return nil, err
	}
	if s == nil || s.capabilityDrivers == nil {
		return nil, fmt.Errorf("local video Driver registry is unavailable")
	}
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.StableDiffusionVideoCapabilityContract, capabilitydriver.Identity{
		ImplementationID: assembly.DriverIdentity.ImplementationID,
		DriverID:         assembly.DriverIdentity.DriverID,
		DriverDialect:    assembly.DriverIdentity.DriverDialect,
	})
	videoDriver, ok := driver.(capabilitydriver.VideoInvocationDriver)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !ok {
		return nil, fmt.Errorf("captured local video Driver is unavailable")
	}
	plan, err := videoDriver.PlanVideoInvocation(capabilitydriver.VideoInvocationInput{
		LoadoutID:              assembly.LoadoutID,
		PortableConfig:         portable,
		ExactBindings:          resolvedAssemblyExactBindings(assembly),
		ExactDependencySources: resolvedAssemblyExactDependencySources(assembly),
		Request:                request,
	})
	if err != nil {
		return nil, err
	}
	if s.localVideoHost.load() == nil {
		return nil, fmt.Errorf("local video execution host is unavailable")
	}
	if err := s.localVideoHost.load().AdmitVideo(plan); err != nil {
		return nil, fmt.Errorf("local video host/package recipe admission: %w", err)
	}
	selected := selectedLocalExecutionFromResolvedAssembly(assembly)
	selected.PortableConfig = portable
	reprojected, err := localResolvedAssemblyForVideo(selected, request, plan)
	if err != nil {
		return nil, err
	}
	if err := validateRehydratedResolvedAssemblyPlan(assembly, reprojected); err != nil {
		return nil, err
	}
	return &localVideoEffectiveInputs{loadoutID: assembly.LoadoutID, plan: plan}, nil
}

func (s *Service) resolveLocalVideoConsumerIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.StableDiffusionVideoCapabilityContract)
	return intent, err
}

func validSelectedVideoExecution(selected *localexecution.SelectedLocalExecution) bool {
	return selected != nil && selected.Configured && strings.TrimSpace(selected.LoadoutID) != "" &&
		selected.CapabilityContract == capabilitydriver.StableDiffusionVideoCapabilityContract && selected.DriverIdentity != nil
}

func normalizeLocalVideoSpec(spec *runtimev1.VideoGenerateScenarioSpec, defaults *structpb.Struct) (*runtimev1.VideoGenerateScenarioSpec, error) {
	cloned, _ := proto.Clone(spec).(*runtimev1.VideoGenerateScenarioSpec)
	if cloned == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if defaults != nil && len(defaults.GetFields()) > 0 {
		descriptor := cloned.ProtoReflect().Descriptor()
		currentRaw, err := protojson.MarshalOptions{UseProtoNames: false}.Marshal(cloned)
		if err != nil {
			return nil, invalidAppAIConfigError()
		}
		current := map[string]any{}
		if err := json.Unmarshal(currentRaw, &current); err != nil {
			return nil, invalidAppAIConfigError()
		}
		allowed := map[protoreflect.Name]bool{"negative_prompt": true, "mode": true, "options": true}
		for key, value := range defaults.GetFields() {
			field := localVideoDefaultField(descriptor, key)
			if field == nil || !allowed[field.Name()] {
				return nil, invalidAppAIConfigError()
			}
			jsonName := field.JSONName()
			incoming := value.AsInterface()
			if existing, exists := current[jsonName]; exists {
				current[jsonName] = mergeLocalVideoDefault(existing, incoming)
			} else {
				current[jsonName] = incoming
			}
		}
		mergedRaw, err := json.Marshal(current)
		if err != nil {
			return nil, invalidAppAIConfigError()
		}
		merged := &runtimev1.VideoGenerateScenarioSpec{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(mergedRaw, merged); err != nil {
			return nil, invalidAppAIConfigError()
		}
		cloned = merged
	}
	if err := validateVideoGenerateScenarioSpec(cloned); err != nil {
		return nil, err
	}
	return cloned, nil
}

func localVideoDefaultField(descriptor protoreflect.MessageDescriptor, key string) protoreflect.FieldDescriptor {
	key = strings.TrimSpace(key)
	fields := descriptor.Fields()
	for index := 0; index < fields.Len(); index++ {
		field := fields.Get(index)
		if key == string(field.Name()) || key == field.JSONName() {
			return field
		}
	}
	return nil
}

func mergeLocalVideoDefault(existing any, incoming any) any {
	existingMap, existingOK := existing.(map[string]any)
	incomingMap, incomingOK := incoming.(map[string]any)
	if !existingOK || !incomingOK {
		return existing
	}
	merged := make(map[string]any, len(existingMap)+len(incomingMap))
	for key, value := range incomingMap {
		merged[key] = value
	}
	for key, value := range existingMap {
		if defaultValue, exists := merged[key]; exists {
			merged[key] = mergeLocalVideoDefault(value, defaultValue)
		} else {
			merged[key] = value
		}
	}
	return merged
}

func (s *Service) resolveLocalVideoInvocationRequest(ctx context.Context, head *runtimev1.ScenarioRequestHead, spec *runtimev1.VideoGenerateScenarioSpec) (capabilitydriver.VideoInvocationRequest, []pendingJobBodyInput, error) {
	if spec == nil || spec.GetOptions() == nil {
		return capabilitydriver.VideoInvocationRequest{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	options := spec.GetOptions()
	if options.GetCameraFixed() || options.GetWatermark() || options.GetDraft() || strings.TrimSpace(options.GetServiceTier()) != "" ||
		options.GetExecutionExpiresAfterSeconds() != 0 {
		return capabilitydriver.VideoInvocationRequest{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	ratio := strings.TrimSpace(options.GetRatio())
	if ratio == "adaptive" {
		return capabilitydriver.VideoInvocationRequest{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	inputs := make([]capabilitydriver.VideoResolvedInput, 0)
	stagedInputs := make([]pendingJobBodyInput, 0)
	for _, item := range spec.GetInputs() {
		if item == nil {
			continue
		}
		if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
			return capabilitydriver.VideoInvocationRequest{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if strings.TrimSpace(item.GetRef().GetArtifactId()) == "" {
			// Local execution never interprets URL text as an Artifact id and does
			// not fetch remote media.
			return capabilitydriver.VideoInvocationRequest{}, nil, grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED,
				grpcerr.ReasonOptions{Message: "local video media input requires an explicit Runtime Artifact reference"},
			)
		}
		resolved, custodyRole, mime, err := s.resolveLocalVideoArtifactInput(ctx, head, item)
		if err != nil {
			return capabilitydriver.VideoInvocationRequest{}, nil, err
		}
		ordinal := len(inputs)
		inputs = append(inputs, resolved)
		stagedInputs = append(stagedInputs, newPendingBytesInput(
			custodyRole,
			mediacustody.MediaKindImage,
			ordinal,
			resolved.SourceIdentity,
			mime,
			resolved.ImageBytes,
			0, 0, nil,
		))
	}
	resolution := strings.TrimSpace(options.GetResolution())
	width, height := nimillm.ParseDimensionPair(resolution)
	if resolution != "" && (width == 0 || height == 0) {
		return capabilitydriver.VideoInvocationRequest{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	var generateAudio *bool
	if options.GenerateAudio != nil {
		value := options.GetGenerateAudio()
		generateAudio = &value
	}
	return capabilitydriver.VideoInvocationRequest{
		Prompt: capabilitydriver.VideoPrompt(spec), NegativePrompt: nimillm.VideoNegativePrompt(spec),
		Width: int(width), Height: int(height), Ratio: ratio, DurationSec: int(options.GetDurationSeconds()),
		FrameCount: int(options.GetFrames()), FPS: int(options.GetFps()), Seed: options.GetSeed(),
		GenerateAudio: generateAudio, ReturnLastFrame: options.GetReturnLastFrame(), Inputs: inputs,
	}, stagedInputs, nil
}

func (s *Service) resolveLocalVideoArtifactInput(ctx context.Context, head *runtimev1.ScenarioRequestHead, item *runtimev1.MediaInputItem) (capabilitydriver.VideoResolvedInput, mediacustody.Role, string, error) {
	artifactID := strings.TrimSpace(item.GetRef().GetArtifactId())
	if artifactID == "" {
		return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
	}
	var source *runtimeartifact.ArtifactSource
	if decision, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
		var err error
		source, err = s.openAuthorizedLocalAppArtifact(ctx, decision, artifactID, localAppArtifactOperationInput)
		if err != nil {
			return capabilitydriver.VideoResolvedInput{}, "", "", err
		}
	} else {
		if s == nil || s.runtimeArtifacts == nil {
			return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		var ok bool
		source, ok = s.runtimeArtifacts.Open(ctx, artifactID)
		if !ok {
			return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		owner := runtimeArtifactOwner(head)
		if owner == nil || source.Record.Owner == nil || source.Record.Owner.RegisteredAppSubject != "" ||
			source.Record.Owner.SubjectUserID != owner.SubjectUserID || source.Record.Owner.AppID != owner.AppID {
			_ = source.Body.Close()
			return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
	}
	defer func() { _ = source.Body.Close() }()
	record := source.Record
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(record.MimeType)), "image/") {
		return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	}
	if record.SizeBytes > runtimeartifact.MaxInlineBytes {
		return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	payload, err := io.ReadAll(io.LimitReader(source.Body, runtimeartifact.MaxInlineBytes+1))
	if err != nil || len(payload) == 0 || int64(len(payload)) != record.SizeBytes {
		if _, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
			return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
	}
	role := capabilitydriver.VideoInputRole("")
	custodyRole := mediacustody.Role("")
	switch item.GetRole() {
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME:
		role = capabilitydriver.VideoInputRoleFirstFrame
		custodyRole = mediacustody.RoleFirstFrame
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME:
		role = capabilitydriver.VideoInputRoleLastFrame
		custodyRole = mediacustody.RoleLastFrame
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
		role = capabilitydriver.VideoInputRoleReferenceImage
		custodyRole = mediacustody.RoleReference
	default:
		return capabilitydriver.VideoResolvedInput{}, "", "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	return capabilitydriver.VideoResolvedInput{
		Role: role, SourceIdentity: artifactID, ImageBytes: payload,
	}, custodyRole, record.MimeType, nil
}

func localVideoInvocationError(err error) error {
	var invocationErr *capabilitydriver.InvocationError
	if !errors.As(err, &invocationErr) {
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	}
	switch invocationErr.Kind {
	case capabilitydriver.InvocationFailureInvalidRequest:
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	case capabilitydriver.InvocationFailureUnsupported:
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED, err, grpcerr.ReasonOptions{})
	case capabilitydriver.InvocationFailureInvalidBinding:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, err, grpcerr.ReasonOptions{})
	default:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, err, grpcerr.ReasonOptions{})
	}
}

func localVideoMediaError(err error) error {
	if err == nil {
		return nil
	}
	kind := videomedia.FailureKindOf(err)
	if kind == videomedia.FailureCodecUnavailable {
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE, err, grpcerr.ReasonOptions{
			Metadata: map[string]string{"media_phase": string(kind)},
		})
	}
	if kind == videomedia.FailureUnavailable {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{
			Metadata: map[string]string{"media_phase": string(kind)},
		})
	}
	return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{
		Metadata: map[string]string{"media_phase": string(kind)},
	})
}

func (s *Service) executeCapturedLocalVideo(
	ctx context.Context,
	effective *localVideoEffectiveInputs,
	onStart localexecution.VideoExecutionStartFunc,
	progress localexecution.VideoProgressFunc,
) (localexecution.RawAVCandidate, error) {
	if s == nil || s.localVideoHost.load() == nil {
		return localexecution.RawAVCandidate{}, localExecutionError(&localexecution.ExecutionError{
			Kind: localexecution.FailureLoad, Err: fmt.Errorf("local video execution host is unavailable"),
		})
	}
	candidate, err := s.localVideoHost.load().ExecuteVideo(ctx, effective.plan, onStart, progress)
	if err != nil {
		if _, ok := grpcerr.ExtractReasonCode(err); ok {
			return candidate, err
		}
		return candidate, localExecutionError(err)
	}
	return candidate, nil
}

func localVideoArtifacts(effective *localVideoEffectiveInputs, result videomedia.Result) ([]*runtimev1.ScenarioArtifact, error) {
	main, err := localVideoArtifact(effective, result)
	if err != nil {
		return nil, err
	}
	if !effective.plan.ReturnLastFrame() {
		if result.LastFrame != nil {
			return nil, fmt.Errorf("local video media returned an unrequested last frame")
		}
		return []*runtimev1.ScenarioArtifact{main}, nil
	}
	lastFrame, err := localVideoLastFrameArtifact(result)
	if err != nil {
		return nil, err
	}
	return []*runtimev1.ScenarioArtifact{main, lastFrame}, nil
}

func localVideoArtifact(effective *localVideoEffectiveInputs, result videomedia.Result) (*runtimev1.ScenarioArtifact, error) {
	if effective == nil || effective.plan == nil || len(result.Bytes) == 0 || result.Facts.MIMEType != videomedia.MIMETypeMP4 {
		return nil, fmt.Errorf("local video artifact projection is incomplete")
	}
	metadata, err := structpb.NewStruct(map[string]any{
		"container":         "mp4",
		"frame_count":       result.Facts.FrameCount,
		"media_validation":  "ffprobe",
		"conditioning_mode": string(effective.plan.ConditioningMode()),
		"prompt":            effective.plan.Prompt(),
		"negative_prompt":   effective.plan.NegativePrompt(),
	})
	if err != nil {
		return nil, err
	}
	return &runtimev1.ScenarioArtifact{
		ArtifactId: "artifact_" + ulid.Make().String(), MimeType: result.Facts.MIMEType,
		Bytes: append([]byte(nil), result.Bytes...), Sha256: result.Facts.SHA256, SizeBytes: result.Facts.SizeBytes,
		DurationMs: result.Facts.Duration.Milliseconds(), Fps: int32(result.Facts.FPS), Width: int32(result.Facts.Width), Height: int32(result.Facts.Height),
		SampleRateHz: int32(result.Facts.SampleRate), Channels: int32(result.Facts.Channels), Metadata: metadata,
	}, nil
}

func localVideoLastFrameArtifact(result videomedia.Result) (*runtimev1.ScenarioArtifact, error) {
	frame := result.LastFrame
	if frame == nil || len(frame.Bytes) == 0 || frame.MIMEType != videomedia.MIMETypePNG || frame.SizeBytes != int64(len(frame.Bytes)) ||
		frame.Width <= 0 || frame.Height <= 0 || frame.FrameIndex < 0 || strings.TrimSpace(frame.SHA256) == "" {
		return nil, fmt.Errorf("local video last-frame artifact projection is incomplete")
	}
	metadata, err := structpb.NewStruct(map[string]any{
		"artifact_role":    "last_frame",
		"source_container": "mp4",
		"frame_index":      frame.FrameIndex,
		"media_validation": "ffmpeg_png_decode",
	})
	if err != nil {
		return nil, err
	}
	return &runtimev1.ScenarioArtifact{
		ArtifactId: "artifact_" + ulid.Make().String(), MimeType: frame.MIMEType,
		Bytes: append([]byte(nil), frame.Bytes...), Sha256: frame.SHA256, SizeBytes: frame.SizeBytes,
		Width: int32(frame.Width), Height: int32(frame.Height), Metadata: metadata,
	}, nil
}
