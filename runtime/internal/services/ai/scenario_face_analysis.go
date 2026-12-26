package ai

import (
	"context"
	"errors"
	"fmt"
	"runtime"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const (
	headGLBMIME   = "model/gltf-binary"
	faceTrackMIME = "application/json"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.head-reconstruction-job
func validateHeadReconstructSpec(spec *runtimev1.HeadReconstructScenarioSpec) error {
	return validateFaceSource(spec, spec.GetInputs(), runtimev1.MediaKind_MEDIA_KIND_IMAGE)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.face-track-job
func validateFaceTrackSpec(spec *runtimev1.FaceTrackScenarioSpec) error {
	return validateFaceSource(spec, spec.GetInputs(), runtimev1.MediaKind_MEDIA_KIND_VIDEO)
}

func validateFaceSource(spec proto.Message, inputs []*runtimev1.MediaInputItem, kind runtimev1.MediaKind) error {
	if len(inputs) != 1 || len(spec.ProtoReflect().GetUnknown()) != 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	source := inputs[0]
	if source.GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE || source.GetMediaKind() != kind ||
		source.GetAttributes() != nil || len(source.ProtoReflect().GetUnknown()) != 0 || len(source.GetRef().ProtoReflect().GetUnknown()) != 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return validateLocalAppMediaInputItems(inputs, 1, false)
}

func (s *Service) submitFaceAnalysisJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest, mode runtimev1.ExecutionMode, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.SubmitScenarioJobResponse, error) {
	contract := scenarioTargetCapability(req.ScenarioType)
	intent, ok := executionintent.FromContext(ctx)
	if !ok || !intent.IsLocal() || intent.CapabilityContract != contract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != contract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	// The shared ingress validates counts and roles before local selection.
	var payload proto.Message
	var source *runtimev1.MediaInputItem
	host := s.localVisionHost.load()
	if spec := req.Spec.GetVisionFaceTrack(); spec != nil {
		payload, source = spec, spec.Inputs[0]
		_, ok = host.(localexecution.GNMTrackExecutionHost)
	} else {
		spec := req.Spec.GetVisionHeadReconstruct()
		payload, source = spec, spec.Inputs[0]
		_, ok = host.(localexecution.GNMHeadExecutionHost)
	}
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	raw, err := protojson.Marshal(payload)
	if err != nil {
		return nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, contract, raw)
	if err != nil {
		return nil, err
	}
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: contract}
	id := source.Ref.GetArtifactId()
	var pending pendingJobBodyInput
	bindings, dependencies := resolvedAssemblyExactBindings(assembly), resolvedAssemblyExactDependencySources(assembly)
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if contract == capabilitydriver.GNMTrackContract {
		body, mime, err := s.resolveOwnedMediaArtifactBytes(ctx, req.Head, id, "video/", runtimeartifact.MediaUploadLimit("video/mp4"))
		if err != nil {
			return nil, err
		}
		if mime != "video/mp4" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		if _, err = (capabilitydriver.GNMTrackDriver{}).Plan(assembly.RecipeID, platform, id, body, bindings, dependencies); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
		}
		pending = newPendingBytesInput(mediacustody.RoleSource, mediacustody.MediaKindVideo, 0, id, mime, body, 0, 0, nil)
	} else {
		body, mime, err := s.resolveOwnedMediaArtifactBytes(ctx, req.Head, id, "image/", runtimeartifact.MaxInlineBytes)
		if err != nil {
			return nil, err
		}
		mime = mediacustody.NormalizeMIME(mime)
		plan, err := (capabilitydriver.GNMHeadDriver{}).Plan(assembly.RecipeID, platform, id, body, mime, bindings, dependencies)
		if errors.Is(err, capabilitydriver.ErrGNMHeadMIME) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		if err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
		pending = newPendingBytesInput(mediacustody.RoleSource, mediacustody.MediaKindImage, 0, id, mime, plan.Source, int32(plan.Width), int32(plan.Height), nil)
	}
	inputs := []pendingJobBodyInput{pending}
	assembly.Inputs = metadataCapturedInputsFromPending(inputs)
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, err
	}
	return s.submitCapturedLocalArtifactJob(ctx, req, mode, ignored, assembly, identity, selected.DisplayName, inputs, s.runVisionAnalysisJob)
}

func validateCapturedFaceAnalysis(a *localResolvedAssembly) error {
	if a.CapabilityContract != a.LoadPlan.Kind || a.Request.Kind != a.CapabilityContract || len(a.RecipeCustody) != 0 || len(a.Inputs) != 1 {
		return fmt.Errorf("incomplete face analysis capture")
	}
	in := a.Inputs[0]
	if in.Role != mediacustody.RoleSource || in.Ordinal != 0 || in.SourceKind != mediacustody.SourceKindArtifact {
		return fmt.Errorf("expected a captured source artifact")
	}
	var id, recipe, consumer string
	var driver capabilitydriver.Identity
	if a.CapabilityContract == capabilitydriver.GNMTrackContract {
		var spec runtimev1.FaceTrackScenarioSpec
		if err := protojson.Unmarshal(a.Request.Payload, &spec); err != nil {
			return fmt.Errorf("read captured tracking request: %w", err)
		}
		if err := validateFaceTrackSpec(&spec); err != nil {
			return err
		}
		if in.MediaKind != mediacustody.MediaKindVideo || in.MIMEType != "video/mp4" {
			return fmt.Errorf("invalid captured video")
		}
		id, recipe, consumer, driver = spec.Inputs[0].Ref.GetArtifactId(), capabilitydriver.GNMTrackRecipeID, capabilitydriver.GNMTrackConsumerID, (capabilitydriver.GNMTrackDriver{}).Identity()
	} else {
		var spec runtimev1.HeadReconstructScenarioSpec
		if err := protojson.Unmarshal(a.Request.Payload, &spec); err != nil {
			return fmt.Errorf("read captured head request: %w", err)
		}
		if err := validateHeadReconstructSpec(&spec); err != nil {
			return err
		}
		if in.MediaKind != mediacustody.MediaKindImage || (in.MIMEType != "image/png" && in.MIMEType != "image/jpeg") || in.Width <= 0 || in.Height <= 0 {
			return fmt.Errorf("invalid captured portrait")
		}
		id, recipe, consumer, driver = spec.Inputs[0].Ref.GetArtifactId(), capabilitydriver.GNMHeadRecipeID, capabilitydriver.GNMHeadConsumerID, (capabilitydriver.GNMHeadDriver{}).Identity()
	}
	if len(a.DependencySources) != 1 || a.DependencySources[0].ConsumerScope != consumer || a.DependencySources[0].DependencyFamily != "python.package-set" {
		return fmt.Errorf("face analysis capture requires the selected worker profile")
	}
	if in.ArtifactID != id || a.RecipeID != recipe || a.DriverIdentity.ImplementationID != driver.ImplementationID || a.DriverIdentity.DriverID != driver.DriverID || a.DriverIdentity.DriverDialect != driver.DriverDialect {
		return fmt.Errorf("captured face analysis inputs disagree with the requested task")
	}
	return nil
}

func (s *Service) executeCapturedFaceAnalysis(ctx context.Context, jobID string, a *localResolvedAssembly, start func() error) ([]byte, *runtimev1.FaceTrackSummary, error) {
	in := a.Inputs[0]
	body, err := s.rehydrateLocalInputBytes(ctx, jobID, a, in)
	if err != nil {
		return nil, nil, fmt.Errorf("read captured face source: %w", err)
	}
	bindings, dependencies := resolvedAssemblyExactBindings(a), resolvedAssemblyExactDependencySources(a)
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if a.CapabilityContract == capabilitydriver.GNMTrackContract {
		host, ok := s.localVisionHost.load().(localexecution.GNMTrackExecutionHost)
		if !ok {
			return nil, nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
		}
		plan, err := (capabilitydriver.GNMTrackDriver{}).Plan(a.RecipeID, platform, in.ArtifactID, body, bindings, dependencies)
		if err != nil {
			return nil, nil, err
		}
		result, err := host.ExecuteGNMTrack(ctx, plan, start)
		if err != nil {
			return nil, nil, err
		}
		return result.JSON, &runtimev1.FaceTrackSummary{FrameCount: result.FrameCount, TrackedCount: result.TrackedCount, DurationMs: result.DurationMs}, nil
	}
	host, ok := s.localVisionHost.load().(localexecution.GNMHeadExecutionHost)
	if !ok {
		return nil, nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	plan, err := (capabilitydriver.GNMHeadDriver{}).Rehydrate(a.RecipeID, platform, in.ArtifactID, body, uint32(in.Width), uint32(in.Height), bindings, dependencies)
	if err != nil {
		return nil, nil, err
	}
	content, err := host.ExecuteGNMHead(ctx, plan, start)
	return content, nil, err
}

func validateFaceAnalysisArtifacts(job *runtimev1.ScenarioJob) error {
	completed := job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED
	tracking := job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK
	summary := job.GetFaceTrackSummary()
	if (summary != nil) != (tracking && completed) {
		return fmt.Errorf("tracking summary does not match job state")
	}
	if !tracking && job.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT {
		return nil
	}
	if !completed {
		if len(job.Artifacts) != 0 {
			return fmt.Errorf("unexpected uncommitted face analysis artifact")
		}
		return nil
	}
	if len(job.Artifacts) != 1 {
		return fmt.Errorf("face analysis requires one committed artifact")
	}
	mime := headGLBMIME
	if tracking {
		mime = faceTrackMIME
		if summary.TrackedCount == 0 || summary.TrackedCount > summary.FrameCount || summary.DurationMs <= 0 || summary.DurationMs > maxLocalAppSafeInteger {
			return fmt.Errorf("invalid facial motion summary")
		}
	}
	a := job.Artifacts[0]
	if !localAppBoundedIdentifier(a.GetArtifactId()) || a.GetArtifactRole() != runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY ||
		a.GetMimeType() != mime || a.GetSizeBytes() <= 0 || a.GetSizeBytes() > maxLocalAppSafeInteger || !isValidHexSHA256(a.GetSha256()) {
		return fmt.Errorf("invalid face analysis artifact")
	}
	return nil
}
