package ai

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"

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

type localResolvedAssemblyFaceSwapPlan struct {
	PlatformTuple      string `json:"platform_tuple"`
	ProfileRoot        string `json:"profile_root"`
	ProfileDigest      string `json:"profile_digest"`
	DriverBundleDigest string `json:"driver_bundle_digest"`
}

// @nimi-authority: rule.nimi.runtime.ai-provider.face-swap-image-job
func validateImageFaceSwapSpec(spec *runtimev1.ImageFaceSwapScenarioSpec) error {
	if spec == nil || len(spec.ProtoReflect().GetUnknown()) != 0 || !localAppBoundedIdentifier(spec.ReferenceImageArtifactId) || !localAppBoundedIdentifier(spec.TargetImageArtifactId) {
		return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{Message: "Image face replacement requires owned reference and target image artifacts"})
	}
	return nil
}

func (s *Service) captureLocalFaceSwapInputs(ctx context.Context, head *runtimev1.ScenarioRequestHead, spec *runtimev1.ImageFaceSwapScenarioSpec) (*localResolvedAssembly, *runtimev1.LoadoutEffectiveInputIdentity, string, []pendingJobBodyInput, error) {
	if err := validateImageFaceSwapSpec(spec); err != nil {
		return nil, nil, "", nil, err
	}
	if _, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); !ok {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	}
	intent, ok := executionintent.FromContext(ctx)
	if !ok || !intent.IsLocal() || intent.CapabilityContract != capabilitydriver.ImageFaceSwapContract {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, nil, "", nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != capabilitydriver.ImageFaceSwapContract {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	resolved, reason := s.capabilityDrivers.Resolve(capabilitydriver.ImageFaceSwapContract, capabilitydriver.IdentityFromProto(selected.DriverIdentity))
	driver, ok := resolved.(imageFaceSwapPlanner)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	reference, refMIME, err := s.resolveLocalImageArtifactInputWithMIME(ctx, head, spec.ReferenceImageArtifactId, capabilitydriver.ImageResolvedInputRoleSource)
	if err != nil {
		return nil, nil, "", nil, err
	}
	target, targetMIME, err := s.resolveLocalImageArtifactInputWithMIME(ctx, head, spec.TargetImageArtifactId, capabilitydriver.ImageResolvedInputRoleSource)
	if err != nil {
		return nil, nil, "", nil, err
	}
	refW, refH, err := localexecution.FaceSwapImageSize(reference.ImageBytes)
	if err != nil {
		return nil, nil, "", nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	targetW, targetH, err := localexecution.FaceSwapImageSize(target.ImageBytes)
	if err != nil {
		return nil, nil, "", nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	platform := runtime.GOOS + "/" + runtime.GOARCH
	plan, err := driver.PlanImageFaceSwapInvocation(platform, selected.RecipeID, reference.ImageBytes, target.ImageBytes, projectInvocationExactBindings(selected.ExactBindings), invocationExactDependencySources(selected.ExactDependencySources))
	if err != nil {
		s.logger.Warn("image face replacement plan rejected", "driver", selected.DriverIdentity.GetDriverDialect(), "error", err)
		return nil, nil, "", nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
	}
	if s.localFaceSwapHost.load() == nil {
		return nil, nil, "", nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	if err := s.localFaceSwapHost.load().AdmitImageFaceSwap(plan); err != nil {
		s.logger.Warn("image face replacement Host rejected", "driver", selected.DriverIdentity.GetDriverDialect(), "error", err)
		return nil, nil, "", nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
	}
	payload, err := protojson.Marshal(spec)
	if err != nil {
		return nil, nil, "", nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, capabilitydriver.ImageFaceSwapContract, payload)
	if err != nil {
		return nil, nil, "", nil, err
	}
	stagedInputs := []pendingJobBodyInput{
		newPendingBytesInput(mediacustody.RoleReference, mediacustody.MediaKindImage, 0, spec.ReferenceImageArtifactId, refMIME, plan.ReferenceImage, int32(refW), int32(refH), nil),
		newPendingBytesInput(mediacustody.RoleSource, mediacustody.MediaKindImage, 0, spec.TargetImageArtifactId, targetMIME, plan.TargetImage, int32(targetW), int32(targetH), nil),
	}
	assembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: "image-face-swap", FaceSwap: faceSwapResolvedLoadPlan(plan, platform)}
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, nil, "", nil, err
	}
	return assembly, identity, selected.DisplayName, stagedInputs, nil
}

func faceSwapResolvedLoadPlan(plan *capabilitydriver.ImageFaceSwapInvocationPlan, platform string) *localResolvedAssemblyFaceSwapPlan {
	return &localResolvedAssemblyFaceSwapPlan{PlatformTuple: platform, ProfileRoot: plan.ProfileRoot, ProfileDigest: plan.ProfileDigest, DriverBundleDigest: plan.DriverBundleDigest}
}

func validatePersistedFaceSwapAssembly(assembly *localResolvedAssembly) error {
	if assembly == nil || assembly.LoadPlan.Kind != "image-face-swap" || assembly.LoadPlan.FaceSwap == nil || assembly.CapabilityContract != capabilitydriver.ImageFaceSwapContract || assembly.Request.Kind != capabilitydriver.ImageFaceSwapContract ||
		len(assembly.RecipeCustody) != 0 {
		return fmt.Errorf("captured face replacement assembly is incomplete")
	}
	spec := &runtimev1.ImageFaceSwapScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, spec); err != nil {
		return err
	}
	if err := validateImageFaceSwapSpec(spec); err != nil {
		return err
	}
	ref, okRef := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleReference, mediacustody.MediaKindImage, 0)
	target, okTarget := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !okRef || !okTarget || len(assembly.Inputs) != 2 ||
		ref.ArtifactID != spec.ReferenceImageArtifactId || target.ArtifactID != spec.TargetImageArtifactId ||
		ref.Width <= 0 || ref.Height <= 0 || target.Width <= 0 || target.Height <= 0 {
		return fmt.Errorf("captured face replacement image metadata is incomplete")
	}
	load := assembly.LoadPlan.FaceSwap
	if strings.TrimSpace(load.PlatformTuple) == "" || !filepath.IsAbs(strings.TrimSpace(load.ProfileRoot)) || strings.TrimSpace(load.ProfileDigest) == "" || strings.TrimSpace(load.DriverBundleDigest) == "" {
		return fmt.Errorf("captured face replacement load plan is incomplete")
	}
	return nil
}

func (s *Service) faceSwapPlanFromResolvedAssembly(ctx context.Context, jobID string, assembly *localResolvedAssembly) (*capabilitydriver.ImageFaceSwapInvocationPlan, error) {
	if err := validatePersistedFaceSwapAssembly(assembly); err != nil {
		return nil, err
	}
	refIn, okRef := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleReference, mediacustody.MediaKindImage, 0)
	targetIn, okTarget := findCapturedInputByRoleKindOrdinal(assembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !okRef || !okTarget {
		return nil, fmt.Errorf("captured face replacement input metadata is missing")
	}
	refBytes, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, refIn)
	if err != nil {
		return nil, fmt.Errorf("rehydrate face replacement reference image: %w", err)
	}
	targetBytes, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, targetIn)
	if err != nil {
		return nil, fmt.Errorf("rehydrate face replacement target image: %w", err)
	}
	load := assembly.LoadPlan.FaceSwap
	driver, err := restoredImageFaceSwapPlanner(assembly)
	if err != nil {
		return nil, err
	}
	plan, err := driver.PlanImageFaceSwapInvocation(load.PlatformTuple, assembly.RecipeID, refBytes, targetBytes, resolvedAssemblyExactBindings(assembly), resolvedAssemblyExactDependencySources(assembly))
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(load, faceSwapResolvedLoadPlan(plan, load.PlatformTuple)) {
		return nil, fmt.Errorf("captured face replacement load plan changed")
	}
	return plan, nil
}
