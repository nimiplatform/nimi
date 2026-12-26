package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"math"
	"runtime"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func validateImageAnalysisSpec(hand *runtimev1.HandLandmarksScenarioSpec, normal *runtimev1.NormalMapScenarioSpec) error {
	invalid := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if (hand == nil) == (normal == nil) {
		return invalid()
	}
	if hand != nil {
		if !localAppBoundedIdentifier(hand.ImageArtifactId) || len(hand.ProtoReflect().GetUnknown()) != 0 {
			return invalid()
		}
		return nil
	}
	if !localAppBoundedIdentifier(normal.ImageArtifactId) || len(normal.ProtoReflect().GetUnknown()) != 0 || (normal.Convention != runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_UNSPECIFIED && normal.Convention != runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_OPENGL && normal.Convention != runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_DIRECTX) {
		return invalid()
	}
	if normal.Strength != nil && (math.IsNaN(float64(*normal.Strength)) || *normal.Strength < 0.1 || *normal.Strength > 2) {
		return invalid()
	}
	return nil
}

func imageAnalysisPlan(assembly *localResolvedAssembly) (*capabilitydriver.ONNXImagePlan, error) {
	return imageAnalysisPlanWithSource(assembly, []byte{0})
}

func (s *Service) imageAnalysisPlanForExecution(ctx context.Context, jobID string, assembly *localResolvedAssembly) (*capabilitydriver.ONNXImagePlan, error) {
	if assembly == nil {
		return nil, fmt.Errorf("image analysis assembly is missing")
	}
	in, ok := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok {
		return nil, fmt.Errorf("captured image analysis metadata is missing")
	}
	source, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, in)
	if err != nil {
		return nil, fmt.Errorf("rehydrate image analysis source: %w", err)
	}
	return imageAnalysisPlanWithSource(assembly, source)
}

func imageAnalysisPlanWithSource(assembly *localResolvedAssembly, source []byte) (*capabilitydriver.ONNXImagePlan, error) {
	if assembly == nil || assembly.Request.Kind != assembly.CapabilityContract || len(assembly.RecipeCustody) != 0 {
		return nil, fmt.Errorf("incomplete image analysis capture")
	}
	key := assembly.CapabilityContract
	var hand *runtimev1.HandLandmarksScenarioSpec
	var normal *runtimev1.NormalMapScenarioSpec
	var spec proto.Message
	switch key {
	case capabilitydriver.HandLandmarksContract:
		hand = &runtimev1.HandLandmarksScenarioSpec{}
		spec = hand
	case capabilitydriver.MaterialNormalsContract:
		normal = &runtimev1.NormalMapScenarioSpec{}
		spec = normal
	default:
		return nil, fmt.Errorf("unknown image analysis capability %q", key)
	}
	if assembly.LoadPlan.Kind != key {
		return nil, fmt.Errorf("image analysis plan does not match captured task")
	}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, spec); err != nil {
		return nil, err
	}
	if err := validateImageAnalysisSpec(hand, normal); err != nil {
		return nil, err
	}
	id := hand.GetImageArtifactId()
	if normal != nil {
		id = normal.ImageArtifactId
	}
	in, ok := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok || len(assembly.Inputs) != 1 || in.ArtifactID != id || in.SizeBytes <= 0 || in.SizeBytes > 32<<20 || in.Width <= 0 || in.Height <= 0 {
		return nil, fmt.Errorf("incomplete image analysis input metadata")
	}
	selected, reason := capabilitydriver.NewProductionRegistry().Resolve(key, capabilitydriver.Identity{ImplementationID: assembly.DriverIdentity.ImplementationID, DriverID: assembly.DriverIdentity.DriverID, DriverDialect: assembly.DriverIdentity.DriverDialect})
	driver, ok := selected.(capabilitydriver.ONNXImageDriver)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, fmt.Errorf("unknown captured image analysis driver")
	}
	return driver.Plan(assembly.RecipeID, runtime.GOOS+"/"+runtime.GOARCH, id, normal, source, resolvedAssemblyExactBindings(assembly), resolvedAssemblyExactDependencySources(assembly))
}

func (s *Service) submitImageAnalysisJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest, mode runtimev1.ExecutionMode, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.SubmitScenarioJobResponse, error) {
	hand, normal := req.GetSpec().GetVisionHandLandmarks(), req.GetSpec().GetImageNormalMap()
	if err := validateImageAnalysisSpec(hand, normal); err != nil {
		return nil, err
	}
	contract, id := capabilitydriver.HandLandmarksContract, hand.GetImageArtifactId()
	var payload proto.Message = hand
	if normal != nil {
		normal = proto.CloneOf(normal)
		if normal.Convention == runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_UNSPECIFIED {
			normal.Convention = runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_OPENGL
		}
		if normal.Strength == nil {
			normal.Strength = proto.Float32(1)
		}
		contract, id, payload = capabilitydriver.MaterialNormalsContract, normal.ImageArtifactId, normal
	}
	intent, ok := executionintent.FromContext(ctx)
	if !ok || !intent.IsLocal() || intent.CapabilityContract != contract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if _, ok := s.localVisionHost.load().(localexecution.ImageAnalysisExecutionHost); !ok {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != contract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	input, mime, err := s.resolveLocalImageArtifactInputWithMIME(ctx, req.GetHead(), id, capabilitydriver.ImageResolvedInputRoleSource)
	if err != nil {
		return nil, err
	}
	width, height, err := localexecution.VisionLocateImageSize(input.ImageBytes)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	raw, err := protojson.Marshal(payload)
	if err != nil {
		return nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, contract, raw)
	if err != nil {
		return nil, err
	}
	stagedInputs := []pendingJobBodyInput{newPendingBytesInput(
		mediacustody.RoleSource, mediacustody.MediaKindImage, 0,
		id, mime, input.ImageBytes, int32(width), int32(height), nil,
	)}
	assembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: contract}
	if _, err := imageAnalysisPlanWithSource(assembly, input.ImageBytes); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
	}
	idFacts, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, err
	}
	return s.submitCapturedLocalArtifactJob(ctx, req, mode, ignored, assembly, idFacts, selected.DisplayName, stagedInputs, s.runVisionAnalysisJob)
}

func (s *Service) runVisionAnalysisJob(ctx context.Context, id string, ticket *localMediaSubmissionTicket) {
	defer ticket.release()
	if !s.scenarioJobs.startExecution(id) {
		_ = s.releaseScenarioBodyCandidates(id)
		return
	}
	defer s.finishScenarioJobExecution(id)
	budget := newScenarioJobExecutionBudget(ctx)
	ctx = budget
	defer budget.close()
	fail := func(err error) {
		if _, ok := grpcerr.ExtractReasonCode(err); !ok {
			err = localImageExecutionError(err)
		}
		s.finishLocalImageJobFailure(ctx, id, err)
	}
	if _, ok, err := s.transitionScenarioJob(id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED, nil); err != nil {
		s.failScenarioJobPersistencePrecondition(id, scenarioJobQueuedPersistenceFailedReason, err)
		return
	} else if !ok {
		return
	}
	assembly, ok := s.scenarioJobs.resolvedAssembly(id)
	if !ok {
		fail(fmt.Errorf("image analysis capture missing"))
		return
	}
	if err := ticket.wait(ctx); err != nil {
		fail(err)
		return
	}
	job, ok := s.scenarioJobs.get(id)
	if !ok {
		return
	}
	var release func()
	defer func() {
		if release != nil {
			release()
		}
	}()
	var slots []runtimeartifact.JobBodySlot
	timeout := 300 * time.Second
	switch assembly.CapabilityContract {
	case capabilitydriver.GNMTrackContract:
		timeout = 900 * time.Second
		slots = []runtimeartifact.JobBodySlot{{ArtifactID: id + "-motion", MaxBytes: capabilitydriver.GNMTrackMaxJSONBytes}}
	case capabilitydriver.GNMHeadContract:
		slots = []runtimeartifact.JobBodySlot{{ArtifactID: id + "-head", MaxBytes: capabilitydriver.GNMHeadMaxGLBBytes}}
	case capabilitydriver.MaterialNormalsContract:
		slots = []runtimeartifact.JobBodySlot{{ArtifactID: id + "-normal-map", MaxBytes: 80 << 20}}
	}
	start := func() error {
		var err error
		release, err = s.acquireAsyncScenarioJobLease(ctx, job.GetHead().GetAppId(), assembly.endpointKey(), "scenario_job_image_analysis")
		if err != nil {
			return err
		}
		if len(slots) > 0 {
			if err = s.prepareScenarioBodySlots(ctx, id, slots); err != nil {
				return err
			}
		}
		if _, ok, err := s.transitionScenarioJob(id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil {
			return err
		} else if !ok {
			return context.Canceled
		}
		ticket.release()
		return budget.start(timeout)
	}
	var summary *runtimev1.FaceTrackSummary
	var hands *runtimev1.HandLandmarksResult
	var artifact *runtimev1.ScenarioArtifact
	var content []byte
	var err error
	if assembly.CapabilityContract == capabilitydriver.GNMHeadContract || assembly.CapabilityContract == capabilitydriver.GNMTrackContract {
		content, summary, err = s.executeCapturedFaceAnalysis(ctx, id, assembly, start)
		mime := headGLBMIME
		if summary != nil {
			mime = faceTrackMIME
		}
		artifact = &runtimev1.ScenarioArtifact{MimeType: mime, ArtifactRole: runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY}
	} else {
		plan, planErr := s.imageAnalysisPlanForExecution(ctx, id, assembly)
		if planErr != nil {
			fail(planErr)
			return
		}
		host, ok := s.localVisionHost.load().(localexecution.ImageAnalysisExecutionHost)
		if !ok {
			fail(fmt.Errorf("image analysis host unavailable"))
			return
		}
		var result localexecution.ImageAnalysisResult
		result, err = host.ExecuteImageAnalysis(ctx, plan, start)
		if err == nil && plan.Driver.Hand {
			hands = result.Hands
			err = validateHandResult(hands, plan.ImageArtifactID, result.Width, result.Height)
		} else if err == nil {
			content = result.PNG
			artifact = &runtimev1.ScenarioArtifact{MimeType: "image/png", Width: int32(result.Width), Height: int32(result.Height)}
		}
	}
	budget.stop()
	if err == nil {
		err = ctx.Err()
	}
	if err != nil {
		fail(err)
		return
	}
	var artifacts []*runtimev1.ScenarioArtifact
	if artifact != nil {
		digest := sha256.Sum256(content)
		artifact.ArtifactId, artifact.SizeBytes, artifact.Sha256 = ulid.Make().String(), int64(len(content)), hex.EncodeToString(digest[:])
		body, err := capabilitydriver.NewIncrementalArtifactBody(io.NopCloser(bytes.NewReader(content)))
		if err != nil {
			fail(err)
			return
		}
		staged, err := s.stageFiniteMediaBodies(ctx, id, job.Head, slots, finiteMediaResult{Artifacts: []*runtimev1.ScenarioArtifact{artifact}, ArtifactBodies: map[string]*capabilitydriver.ArtifactBody{artifact.ArtifactId: body}})
		if err != nil {
			fail(err)
			return
		}
		capabilitydriver.CloseArtifactBodies(staged.ArtifactBodies)
		artifacts, err = bindRuntimeJobArtifacts(id, job.Head, staged.Artifacts)
		if err != nil {
			fail(err)
			return
		}
	}
	_, _, err = s.transitionScenarioJob(id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, func(job *runtimev1.ScenarioJob) {
		job.Artifacts = artifacts
		job.HandLandmarks = hands
		job.FaceTrackSummary = summary
		job.ProgressCurrentStep, job.ProgressTotalSteps, job.ProgressPercent = 1, 1, 100
		job.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
		job.ReasonDetail = ""
		job.Diagnostic = nil
	})
	if err != nil {
		if s.scenarioJobs.hasResultCandidate(id) {
			s.setNativeObservationIssue(id, 0, err)
		} else {
			fail(err)
		}
	}
}

func validateHandResult(r *runtimev1.HandLandmarksResult, id string, width, height uint32) error {
	if r == nil || !localAppBoundedIdentifier(id) || width == 0 || height == 0 || uint64(width)*uint64(height) > 16<<20 || r.Width != width || r.Height != height || r.ImageArtifactId != id || len(r.Hands) > 2016 {
		return fmt.Errorf("invalid hand observation geometry")
	}
	for _, h := range r.Hands {
		if h == nil || len(h.Joints) != 21 {
			return fmt.Errorf("incomplete anatomical landmarks")
		}
		for _, p := range h.Joints {
			if p == nil || math.IsNaN(float64(p.X)) || math.IsNaN(float64(p.Y)) || math.IsInf(float64(p.X), 0) || math.IsInf(float64(p.Y), 0) {
				return fmt.Errorf("nonfinite anatomical landmark")
			}
		}
	}
	return nil
}
