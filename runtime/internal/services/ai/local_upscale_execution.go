package ai

import (
	"context"
	"fmt"
	"io"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

func validateMediaUpscaleSpec(spec *runtimev1.MediaUpscaleScenarioSpec, kind runtimev1.MediaKind) error {
	if !validUpscaleSource(spec, kind) || !localAppBoundedIdentifier(spec.Inputs[0].GetRef().GetArtifactId()) || spec.TargetResolution != "" ||
		(spec.Scale != 2 && spec.Scale != 4) || (spec.Seed != nil && (*spec.Seed < 0 || *spec.Seed > 2147483647)) {
		return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{Message: "Super-resolution requires an owned source artifact, scale 2 or 4 and a nonnegative signed-int32 seed"})
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.media-upscale-contract
func (s *Service) captureLocalUpscaleInputs(ctx context.Context, head *runtimev1.ScenarioRequestHead, spec *runtimev1.MediaUpscaleScenarioSpec, video bool) (*localResolvedAssembly, *runtimev1.LoadoutEffectiveInputIdentity, string, []pendingJobBodyInput, error) {
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	}
	contract, kind := capabilitydriver.ImageUpscaleContract, "image-upscale"
	mediaKind := mediacustody.MediaKindImage
	if video {
		contract, kind = capabilitydriver.VideoUpscaleContract, "video-upscale"
		mediaKind = mediacustody.MediaKindVideo
	}
	if err := validateMediaUpscaleSpec(spec, mediaKind.ToProto()); err != nil {
		return nil, nil, "", nil, err
	}
	intent, ok := executionintent.FromContext(ctx)
	if !ok || !intent.IsLocal() || intent.CapabilityContract != contract {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, nil, "", nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != contract {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	resolved, reason := s.capabilityDrivers.Resolve(contract, capabilitydriver.IdentityFromProto(selected.DriverIdentity))
	driver, ok := resolved.(capabilitydriver.UpscaleDriver)
	if !ok || driver.Video != video || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	owned, err := s.openAuthorizedLocalAppArtifact(ctx, decision, spec.Inputs[0].GetRef().GetArtifactId(), localAppArtifactOperationInput)
	if err != nil {
		return nil, nil, "", nil, err
	}
	defer func() { _ = owned.Body.Close() }()
	if owned.Record.SizeBytes <= 0 || owned.Record.SizeBytes > localexecution.MaxUpscaleInputBytes {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	source, err := io.ReadAll(io.LimitReader(owned.Body, localexecution.MaxUpscaleInputBytes+1))
	if err != nil || int64(len(source)) != owned.Record.SizeBytes {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	}
	plan, err := driver.PlanUpscale(selected.RecipeID, spec, source, owned.Record.MimeType, projectInvocationExactBindings(selected.ExactBindings), invocationExactDependencySources(selected.ExactDependencySources))
	if err != nil {
		return nil, nil, "", nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	if s.localUpscaleHost.load() == nil {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	if err := s.localUpscaleHost.load().AdmitUpscale(plan); err != nil {
		return nil, nil, "", nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
	}
	payload, err := protojson.Marshal(spec)
	if err != nil {
		return nil, nil, "", nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, contract, payload)
	if err != nil {
		return nil, nil, "", nil, err
	}
	stagedInputs := []pendingJobBodyInput{newPendingBytesInput(
		mediacustody.RoleSource, mediaKind, 0,
		spec.Inputs[0].GetRef().GetArtifactId(), plan.MIMEType, plan.Source, 0, 0, nil,
	)}
	assembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	assembly.Request.MIMEType = plan.MIMEType
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: kind}
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, nil, "", nil, err
	}
	return assembly, identity, selected.DisplayName, stagedInputs, nil
}

func upscalePlanFromResolvedAssembly(assembly *localResolvedAssembly) (*capabilitydriver.UpscaleInvocationPlan, error) {
	return upscalePlanFromResolvedAssemblyWithSource(assembly, []byte{0})
}

func (s *Service) upscalePlanForExecution(ctx context.Context, jobID string, assembly *localResolvedAssembly) (*capabilitydriver.UpscaleInvocationPlan, error) {
	if assembly == nil {
		return nil, fmt.Errorf("super-resolution assembly is required")
	}
	mediaKind := mediacustody.MediaKindImage
	if assembly.LoadPlan.Kind == "video-upscale" {
		mediaKind = mediacustody.MediaKindVideo
	}
	in, ok := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediaKind, 0)
	if !ok {
		return nil, fmt.Errorf("captured super-resolution input metadata is missing")
	}
	source, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, in)
	if err != nil {
		return nil, fmt.Errorf("rehydrate super-resolution source: %w", err)
	}
	return upscalePlanFromResolvedAssemblyWithSource(assembly, source)
}

func upscalePlanFromResolvedAssemblyWithSource(assembly *localResolvedAssembly, source []byte) (*capabilitydriver.UpscaleInvocationPlan, error) {
	if assembly == nil || (assembly.LoadPlan.Kind != "image-upscale" && assembly.LoadPlan.Kind != "video-upscale") || len(assembly.RecipeCustody) != 0 {
		return nil, fmt.Errorf("captured super-resolution assembly is incomplete")
	}
	video := assembly.LoadPlan.Kind == "video-upscale"
	contract := capabilitydriver.ImageUpscaleContract
	mediaKind := mediacustody.MediaKindImage
	if video {
		contract = capabilitydriver.VideoUpscaleContract
		mediaKind = mediacustody.MediaKindVideo
	}
	if assembly.CapabilityContract != contract || assembly.Request.Kind != contract {
		return nil, fmt.Errorf("captured super-resolution capability differs")
	}
	spec := &runtimev1.MediaUpscaleScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, spec); err != nil {
		return nil, err
	}
	if err := validateMediaUpscaleSpec(spec, mediaKind.ToProto()); err != nil {
		return nil, err
	}
	in, ok := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediaKind, 0)
	if !ok || len(assembly.Inputs) != 1 || in.ArtifactID != spec.Inputs[0].GetRef().GetArtifactId() || in.SizeBytes <= 0 || in.SizeBytes > localexecution.MaxUpscaleInputBytes {
		return nil, fmt.Errorf("captured super-resolution input metadata is incomplete")
	}
	resolved, reason := capabilitydriver.NewProductionRegistry().Resolve(contract, capabilitydriver.Identity{ImplementationID: assembly.DriverIdentity.ImplementationID, DriverID: assembly.DriverIdentity.DriverID, DriverDialect: assembly.DriverIdentity.DriverDialect})
	driver, ok := resolved.(capabilitydriver.UpscaleDriver)
	if !ok || driver.Video != video || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, fmt.Errorf("captured super-resolution Driver is unavailable")
	}
	return driver.PlanUpscale(assembly.RecipeID, spec, source, assembly.Request.MIMEType, resolvedAssemblyExactBindings(assembly), resolvedAssemblyExactDependencySources(assembly))
}
