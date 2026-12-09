package ai

import (
	"context"
	"fmt"
	"reflect"
	"runtime"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

type localResolvedAssemblyVisionPlan struct {
	PlatformTuple      string `json:"platform_tuple"`
	Backend            string `json:"backend"`
	ProfileRoot        string `json:"profile_root"`
	ProfileDigest      string `json:"profile_digest"`
	DriverBundleDigest string `json:"driver_bundle_digest"`
	DriverProtocol     string `json:"driver_protocol"`
	Width              uint32 `json:"width"`
	Height             uint32 `json:"height"`
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r126
func validateVisionLocateSpec(spec *runtimev1.VisionLocateScenarioSpec) error {
	if spec == nil || len(spec.ProtoReflect().GetUnknown()) != 0 || spec.ImageArtifactId == "" || len(spec.ImageArtifactId) > 128 || strings.TrimSpace(spec.ImageArtifactId) != spec.ImageArtifactId ||
		!utf8.ValidString(spec.Query) || strings.TrimSpace(spec.Query) == "" || len(spec.Query) > localexecution.MaxVisionLocateQueryBytes {
		return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{Message: "Locate requires an owned image artifact and a query of at most 8 KiB"})
	}
	if spec.Geometry != runtimev1.VisionLocateGeometry_VISION_LOCATE_GEOMETRY_BOX && spec.Geometry != runtimev1.VisionLocateGeometry_VISION_LOCATE_GEOMETRY_POINT {
		return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{Message: "Locate geometry must be BOX or POINT"})
	}
	return nil
}

type localVisionEffectiveInputs struct {
	assembly     *localResolvedAssembly
	identity     *runtimev1.LoadoutEffectiveInputIdentity
	displayName  string
	stagedInputs []pendingJobBodyInput
}

func (s *Service) captureLocalVisionEffectiveInputs(ctx context.Context, head *runtimev1.ScenarioRequestHead, spec *runtimev1.VisionLocateScenarioSpec) (*localVisionEffectiveInputs, error) {
	if err := validateVisionLocateSpec(spec); err != nil {
		return nil, err
	}
	intent, ok := executionintent.FromContext(ctx)
	if !ok {
		var err error
		_, intent, err = s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.VisionLocateContract)
		if err != nil {
			return nil, err
		}
	}
	if !intent.IsLocal() || intent.CapabilityContract != capabilitydriver.VisionLocateContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != capabilitydriver.VisionLocateContract || len(selected.ExactBindings) != 1 {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.VisionLocateContract, capabilitydriver.IdentityFromProto(selected.DriverIdentity))
	visionDriver, ok := driver.(capabilitydriver.VisionLocateDriver)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	if !visionDriver.SupportsGeometry(spec.Geometry) {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{Message: "The selected Locate model does not support this geometry"})
	}
	input, mime, err := s.resolveLocalImageArtifactInputWithMIME(ctx, head, spec.ImageArtifactId, capabilitydriver.ImageResolvedInputRoleSource)
	if err != nil {
		return nil, err
	}
	width, height, err := localexecution.VisionLocateImageSize(input.ImageBytes)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	platform := runtime.GOOS + "/" + runtime.GOARCH
	plan, err := visionDriver.PlanVisionLocateInvocation(capabilitydriver.VisionLocateInvocationInput{
		RecipeID: selected.RecipeID, PlatformTuple: platform, Request: spec, ImageBytes: input.ImageBytes, Width: width, Height: height,
		Bindings: projectInvocationExactBindings(selected.ExactBindings), DependencySources: invocationExactDependencySources(selected.ExactDependencySources),
	})
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
	}
	if s.localVisionHost.load() == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	assembly, err := localResolvedAssemblyForVision(selected, plan, platform)
	if err != nil {
		return nil, err
	}
	stagedInputs := []pendingJobBodyInput{newPendingBytesInput(
		mediacustody.RoleSource, mediacustody.MediaKindImage, 0,
		spec.ImageArtifactId, mime, plan.ImageBytes, int32(width), int32(height), nil,
	)}
	assembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, err
	}
	return &localVisionEffectiveInputs{assembly: assembly, identity: identity, displayName: selected.DisplayName, stagedInputs: stagedInputs}, nil
}

func localResolvedAssemblyForVision(selected *localexecution.SelectedLocalExecution, plan *capabilitydriver.VisionLocateInvocationPlan, platform string) (*localResolvedAssembly, error) {
	raw, err := protojson.Marshal(plan.Request)
	if err != nil {
		return nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, capabilitydriver.VisionLocateContract, raw)
	if err != nil {
		return nil, err
	}
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: "vision", Vision: visionResolvedLoadPlan(plan, platform)}
	assembly.ProcessIdentity.ModelAssetID = plan.Binding.ModelAssetID
	if len(plan.ImageBytes) > 0 {
		assembly.Inputs = []mediacustody.CapturedInput{{
			Role:       mediacustody.RoleSource,
			MediaKind:  mediacustody.MediaKindImage,
			Ordinal:    0,
			SourceKind: mediacustody.SourceKindArtifact,
			ArtifactID: strings.TrimSpace(plan.Request.GetImageArtifactId()),
			MIMEType:   "image/png",
			SHA256:     sha256HexOf(plan.ImageBytes),
			SizeBytes:  int64(len(plan.ImageBytes)),
			Width:      int32(plan.Width),
			Height:     int32(plan.Height),
		}}
	}
	return assembly, nil
}

func visionResolvedLoadPlan(plan *capabilitydriver.VisionLocateInvocationPlan, platform string) *localResolvedAssemblyVisionPlan {
	return &localResolvedAssemblyVisionPlan{PlatformTuple: platform, Backend: plan.Backend, ProfileRoot: plan.ProfileRoot, ProfileDigest: plan.ProfileDigest, DriverBundleDigest: plan.DriverBundleDigest, DriverProtocol: plan.DriverProtocol, Width: plan.Width, Height: plan.Height}
}

func visionPlanFromResolvedAssembly(assembly *localResolvedAssembly) (*capabilitydriver.VisionLocateInvocationPlan, error) {
	return visionPlanFromResolvedAssemblyWithImage(assembly, []byte{0})
}

func (s *Service) visionPlanForExecution(ctx context.Context, jobID string, assembly *localResolvedAssembly) (*capabilitydriver.VisionLocateInvocationPlan, error) {
	if assembly == nil {
		return nil, fmt.Errorf("Locate assembly is required")
	}
	in, ok := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok {
		return nil, fmt.Errorf("captured Locate image metadata is missing")
	}
	imageBytes, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, in)
	if err != nil {
		return nil, fmt.Errorf("rehydrate Locate image: %w", err)
	}
	return visionPlanFromResolvedAssemblyWithImage(assembly, imageBytes)
}

func visionPlanFromResolvedAssemblyWithImage(assembly *localResolvedAssembly, imageBytes []byte) (*capabilitydriver.VisionLocateInvocationPlan, error) {
	if assembly == nil || assembly.LoadPlan.Kind != "vision" || assembly.LoadPlan.Vision == nil || assembly.CapabilityContract != capabilitydriver.VisionLocateContract ||
		assembly.Request.Kind != capabilitydriver.VisionLocateContract ||
		len(assembly.RecipeCustody) != 0 {
		return nil, fmt.Errorf("captured Locate assembly is incomplete")
	}
	request := &runtimev1.VisionLocateScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, request); err != nil {
		return nil, err
	}
	if err := validateVisionLocateSpec(request); err != nil {
		return nil, err
	}
	in, ok := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok || len(assembly.Inputs) != 1 || in.ArtifactID != request.ImageArtifactId || in.SizeBytes <= 0 || in.SizeBytes > localexecution.MaxVisionLocateImageBytes {
		return nil, fmt.Errorf("captured Locate image metadata is incomplete")
	}
	driver, reason := capabilitydriver.NewProductionRegistry().Resolve(capabilitydriver.VisionLocateContract, capabilitydriver.Identity{
		ImplementationID: assembly.DriverIdentity.ImplementationID,
		DriverID:         assembly.DriverIdentity.DriverID,
		DriverDialect:    assembly.DriverIdentity.DriverDialect,
	})
	visionDriver, ok := driver.(capabilitydriver.VisionLocateDriver)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !visionDriver.SupportsGeometry(request.Geometry) {
		return nil, fmt.Errorf("captured Locate Driver or geometry is unsupported")
	}
	load := assembly.LoadPlan.Vision
	plan, err := visionDriver.PlanVisionLocateInvocation(capabilitydriver.VisionLocateInvocationInput{
		RecipeID: assembly.RecipeID, PlatformTuple: load.PlatformTuple, Request: request, ImageBytes: imageBytes,
		Width: load.Width, Height: load.Height, Bindings: resolvedAssemblyExactBindings(assembly), DependencySources: resolvedAssemblyExactDependencySources(assembly),
	})
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(load, visionResolvedLoadPlan(plan, load.PlatformTuple)) || assembly.ProcessIdentity.ModelAssetID != plan.Binding.ModelAssetID {
		return nil, fmt.Errorf("captured Locate load plan changed")
	}
	return plan, nil
}

func cloneVisionLocateSpec(spec *runtimev1.VisionLocateScenarioSpec) *runtimev1.VisionLocateScenarioSpec {
	if spec == nil {
		return nil
	}
	return proto.Clone(spec).(*runtimev1.VisionLocateScenarioSpec)
}
