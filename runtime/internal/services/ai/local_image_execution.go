package ai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// localImageEffectiveInputs is the immutable p-caiex-011 capture. Background
// execution consumes only plan and request from this snapshot; it never reads
// AIConfig, selection, bindings, or LocalAsset state again.
type localImageEffectiveInputs struct {
	head                   *runtimev1.ScenarioRequestHead
	intent                 executionintent.Intent
	loadoutID              string
	effectiveInputIdentity *runtimev1.LoadoutEffectiveInputIdentity
	displayName            string
	driverIdentity         *runtimev1.CapabilityImplementationIdentity
	portableConfig         *structpb.Struct
	requirements           []*capabilitydriver.LocalCapabilityRequirement
	exactBindings          []capabilitydriver.InvocationExactBinding
	contentIDs             []string
	request                *runtimev1.ImageGenerateScenarioSpec
	plan                   *capabilitydriver.ImageInvocationPlan
	resolvedAssembly       *localResolvedAssembly
	stagedInputs           []pendingJobBodyInput
}

func (input *localImageEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	if input.displayName != "" {
		return input.displayName
	}
	return input.loadoutID
}

func (s *Service) captureLocalImageEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.ImageGenerateScenarioSpec,
) (*localImageEffectiveInputs, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveLocalImageConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsLocal() || intent.CapabilityContract != capabilitydriver.StableDiffusionCapabilityContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		if s.logger != nil {
			reason, _ := grpcerr.ExtractReasonCode(err)
			metadata, _ := grpcerr.ExtractReasonMetadata(err)
			s.logger.Warn("resolve local image execution failed",
				"event", "runtime.ai.local_image_execution_resolution_failed",
				"reason", reason.String(),
				"metadata", metadata,
			)
		}
		return nil, err
	}
	if !validSelectedImageExecution(selected) {
		if s.logger != nil {
			s.logger.Warn("resolved local image execution is not configured",
				"event", "runtime.ai.local_image_execution_not_configured",
				"has_selection", selected != nil,
				"configured", selected != nil && selected.Configured,
				"requirements", selectedImageRequirementCount(selected),
				"bindings", selectedImageBindingCount(selected),
			)
		}
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	if err := requireSelectedFeatures(intent.RequiredFeatures, selected.ConfiguredFeatures); err != nil {
		return nil, err
	}

	request, err := normalizeLocalImageRequest(spec, intent.Defaults)
	if err != nil {
		return nil, err
	}
	if err := requireSelectedImageRequestFeatures(request, selected); err != nil {
		return nil, err
	}
	inputs, inputMIMEs, err := s.resolveLocalImageInputs(ctx, head, request)
	if err != nil {
		return nil, err
	}

	identity := capabilitydriver.IdentityFromProto(selected.DriverIdentity)
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.StableDiffusionCapabilityContract, identity)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	imageDriver, ok := driver.(capabilitydriver.ImageInvocationDriver)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}

	exactBindings := projectInvocationExactBindings(selected.ExactBindings)
	contentIDs := make([]string, 0, len(selected.ExactBindings))
	for _, binding := range selected.ExactBindings {
		contentIDs = append(contentIDs, binding.VerifiedContentID+"/"+binding.EntrySHA256)
	}
	sort.Strings(contentIDs)
	portable, _ := proto.Clone(selected.PortableConfig).(*structpb.Struct)
	capturedRequest, _ := proto.Clone(request).(*runtimev1.ImageGenerateScenarioSpec)
	// The custody reference is consumed by the service owner. Driver planning
	// receives only the already-authorized immutable bytes; strip all media
	// reference carriers and keep only attribute-only CONTROL metadata if any.
	capturedRequest.Inputs = stripLocalImageSpecInputRefs(capturedRequest.GetInputs())
	plan, err := imageDriver.PlanImageInvocation(capabilitydriver.ImageInvocationInput{
		RecipeID:               selected.RecipeID,
		PortableConfig:         portable,
		SupportedFeatures:      append([]string(nil), selected.ConfiguredFeatures...),
		ExactBindings:          append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...),
		ExactDependencySources: invocationExactDependencySources(selected.ExactDependencySources),
		Request:                capturedRequest,
		Inputs:                 inputs,
	})
	if err != nil {
		return nil, localImageInvocationError(err)
	}
	if plan == nil || strings.TrimSpace(plan.ProcessKey()) == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	if s.localImageHost.load() == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED)
	}
	if err := s.localImageHost.load().AdmitImage(plan); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH, err, grpcerr.ReasonOptions{Message: "local image host/package recipe tuple is unsupported"})
	}
	resolvedAssembly, err := localResolvedAssemblyForImage(selected, capturedRequest, plan)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local image ResolvedAssembly capture failed"})
	}
	stagedInputs := stageLocalImagePlanInputs(plan.RequestPlan(), inputMIMEs)
	resolvedAssembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	effectiveInputIdentity, err := projectResolvedAssemblyEffectiveInputIdentity(resolvedAssembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local image ResolvedAssembly attribution failed"})
	}
	implementation, _ := proto.Clone(selected.DriverIdentity).(*runtimev1.CapabilityImplementationIdentity)
	requirements := capabilitydriver.CloneLocalCapabilityRequirements(selected.Requirements)
	return &localImageEffectiveInputs{
		head:                   cloneScenarioHead(head),
		intent:                 executionintent.Clone(intent),
		loadoutID:              strings.TrimSpace(selected.LoadoutID),
		effectiveInputIdentity: effectiveInputIdentity,
		displayName:            strings.TrimSpace(selected.DisplayName),
		driverIdentity:         implementation,
		portableConfig:         portable,
		requirements:           requirements,
		exactBindings:          append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...),
		contentIDs:             append([]string(nil), contentIDs...),
		request:                capturedRequest,
		plan:                   plan,
		resolvedAssembly:       resolvedAssembly,
		stagedInputs:           stagedInputs,
	}, nil
}

func selectedImageRequirementCount(selected *localexecution.SelectedLocalExecution) int {
	if selected == nil {
		return 0
	}
	return len(selected.Requirements)
}

func selectedImageBindingCount(selected *localexecution.SelectedLocalExecution) int {
	if selected == nil {
		return 0
	}
	return len(selected.ExactBindings)
}

func (s *Service) localImageEffectiveInputsFromResolvedAssembly(ctx context.Context, jobID string, assembly *localResolvedAssembly) (*localImageEffectiveInputs, error) {
	if err := validateLocalResolvedAssembly(assembly); err != nil {
		return nil, err
	}
	if assembly.CapabilityContract != capabilitydriver.StableDiffusionCapabilityContract || assembly.Request.Kind != "image.generate" ||
		assembly.LoadPlan.Kind != "image" || assembly.LoadPlan.Image == nil {
		return nil, fmt.Errorf("local image ResolvedAssembly contract is mismatched")
	}
	request := &runtimev1.ImageGenerateScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, request); err != nil {
		return nil, fmt.Errorf("decode local image ResolvedAssembly request: %w", err)
	}
	portable, err := resolvedAssemblyPortableConfig(assembly)
	if err != nil {
		return nil, err
	}
	var inputs []capabilitydriver.ImageResolvedInput
	switch assembly.LoadPlan.Image.Request.Kind {
	case "text-to-image":
	case "instruction-edit", "control-image":
		for _, in := range assembly.Inputs {
			data, err := s.rehydrateLocalInputBytes(ctx, jobID, assembly, in)
			if err != nil {
				return nil, fmt.Errorf("rehydrate local image %s input: %w", in.Role, err)
			}
			sourceID := strings.TrimSpace(in.ArtifactID)
			if sourceID == "" {
				sourceID = assembly.LoadPlan.Image.Request.SourceIdentity
			}
			var resolved capabilitydriver.ImageResolvedInput
			switch in.Role {
			case mediacustody.RoleSource:
				resolved = capabilitydriver.ImageResolvedInput{
					Role:           capabilitydriver.ImageResolvedInputRoleInit,
					SourceIdentity: sourceID,
					ImageBytes:     data,
					MIMEType:       in.MIMEType,
					Width:          int(in.Width),
					Height:         int(in.Height),
				}
			case mediacustody.RoleReference:
				resolved = capabilitydriver.ImageResolvedInput{
					Role:           capabilitydriver.ImageResolvedInputRoleReference,
					SourceIdentity: sourceID,
					ImageBytes:     data,
					MIMEType:       in.MIMEType,
					Width:          int(in.Width),
					Height:         int(in.Height),
				}
			case mediacustody.RoleMask:
				resolved = capabilitydriver.ImageResolvedInput{
					Role:           capabilitydriver.ImageResolvedInputRoleMask,
					SourceIdentity: sourceID,
					ImageBytes:     data,
					MIMEType:       in.MIMEType,
					Width:          int(in.Width),
					Height:         int(in.Height),
				}
			case mediacustody.RoleControl:
				ctrlType := strings.TrimSpace(in.Attributes["control_type"])
				if ctrlType == "" {
					ctrlType = assembly.LoadPlan.Image.Request.ControlType
				}
				var ctrlStrength *float64
				if rawStrength, ok := in.Attributes["control_strength"]; ok && strings.TrimSpace(rawStrength) != "" {
					if parsed, parseErr := strconv.ParseFloat(rawStrength, 64); parseErr == nil {
						ctrlStrength = &parsed
					}
				} else if assembly.LoadPlan.Image.Request.ControlStrength > 0 {
					v := assembly.LoadPlan.Image.Request.ControlStrength
					ctrlStrength = &v
				}
				resolved = capabilitydriver.ImageResolvedInput{
					Role:            capabilitydriver.ImageResolvedInputRoleControl,
					SourceIdentity:  sourceID,
					ImageBytes:      data,
					MIMEType:        in.MIMEType,
					Width:           int(in.Width),
					Height:          int(in.Height),
					ControlType:     ctrlType,
					ControlStrength: ctrlStrength,
				}
			default:
				return nil, fmt.Errorf("captured local image input role %q is unsupported", in.Role)
			}
			inputs = append(inputs, resolved)
		}
	default:
		return nil, fmt.Errorf("captured local image request variant %q is unsupported", assembly.LoadPlan.Image.Request.Kind)
	}
	if s == nil || s.capabilityDrivers == nil {
		return nil, fmt.Errorf("local image Driver registry is unavailable")
	}
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.StableDiffusionCapabilityContract, capabilitydriver.Identity{
		ImplementationID: assembly.DriverIdentity.ImplementationID,
		DriverID:         assembly.DriverIdentity.DriverID,
		DriverDialect:    assembly.DriverIdentity.DriverDialect,
	})
	imageDriver, ok := driver.(capabilitydriver.ImageInvocationDriver)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !ok {
		return nil, fmt.Errorf("captured local image Driver is unavailable")
	}
	plan, err := imageDriver.PlanImageInvocation(capabilitydriver.ImageInvocationInput{
		RecipeID:               assembly.RecipeID,
		PortableConfig:         portable,
		SupportedFeatures:      append([]string(nil), assembly.ConfiguredFeatures...),
		ExactBindings:          resolvedAssemblyExactBindings(assembly),
		ExactDependencySources: resolvedAssemblyExactDependencySources(assembly),
		Request:                request,
		Inputs:                 inputs,
	})
	if err != nil {
		return nil, err
	}
	if s.localImageHost.load() == nil {
		return nil, fmt.Errorf("local image execution host is unavailable")
	}
	if err := s.localImageHost.load().AdmitImage(plan); err != nil {
		return nil, fmt.Errorf("local image host/package recipe admission: %w", err)
	}
	selected := selectedLocalExecutionFromResolvedAssembly(assembly)
	selected.PortableConfig = portable
	reprojected, err := localResolvedAssemblyForImage(selected, request, plan)
	if err != nil {
		return nil, err
	}
	if err := validateRehydratedResolvedAssemblyPlan(assembly, reprojected); err != nil {
		return nil, err
	}
	return &localImageEffectiveInputs{loadoutID: assembly.LoadoutID, request: request, plan: plan}, nil
}

func (s *Service) resolveLocalImageConsumerIntent(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.StableDiffusionCapabilityContract)
	return intent, err
}

func validSelectedImageExecution(selected *localexecution.SelectedLocalExecution) bool {
	return selected != nil && selected.Configured &&
		strings.TrimSpace(selected.LoadoutID) != "" &&
		selected.CapabilityContract == capabilitydriver.StableDiffusionCapabilityContract &&
		selected.DriverIdentity != nil &&
		selectedLocalExecutionBindingsComplete(selected)
}

func requireSelectedImageRequestFeatures(spec *runtimev1.ImageGenerateScenarioSpec, selected *localexecution.SelectedLocalExecution) error {
	if spec == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	var configured []string
	var desc capabilitydriver.SDCppImageDescriptor
	hasDesc := false
	hasControlNetBinding := false
	if selected != nil {
		configured = selected.ConfiguredFeatures
		desc, hasDesc = capabilitydriver.LookupSDCppImageDescriptor(selected.RecipeID)
		for _, binding := range selected.ExactBindings {
			if binding.RequirementID == capabilitydriver.StableDiffusionControlNetRequirementID && strings.TrimSpace(binding.AbsolutePath) != "" {
				hasControlNetBinding = true
				break
			}
		}
	}
	hasSourceImage := false
	hasReferenceImage := false
	hasMaskImage := false
	hasControlImage := false
	for _, item := range spec.GetInputs() {
		if item == nil {
			continue
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			hasSourceImage = true
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
			hasReferenceImage = true
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK:
			hasMaskImage = true
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL:
			hasControlImage = true
		}
	}
	if hasControlImage {
		if !hasDesc || !desc.Capabilities.SupportsControl {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if err := requireSelectedFeatures([]string{aicapabilities.FeatureInputImage}, configured); err != nil {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_ASSET_SLOT_MISSING)
		}
		if desc.ControlNetSlot != nil && !hasControlNetBinding {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_ASSET_SLOT_MISSING)
		}
	}
	if hasReferenceImage {
		if hasDesc && !desc.Capabilities.SupportsReferenceImages {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if err := requireSelectedFeatures([]string{aicapabilities.FeatureInputImage}, configured); err != nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
	}
	if hasSourceImage {
		if !hasDesc || !desc.Capabilities.SupportsInitImage {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if desc.RequiresInputImageFeature {
			if err := requireSelectedFeatures([]string{aicapabilities.FeatureInputImage}, configured); err != nil {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
			}
		}
	}
	if hasMaskImage {
		if !hasDesc || !desc.Capabilities.SupportsMask {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if err := requireSelectedFeatures([]string{aicapabilities.FeatureInputMask}, configured); err != nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		if !hasSourceImage {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	return nil
}

func stripLocalImageSpecInputRefs(items []*runtimev1.MediaInputItem) []*runtimev1.MediaInputItem {
	if len(items) == 0 {
		return nil
	}
	var kept []*runtimev1.MediaInputItem
	for _, item := range items {
		if item == nil || item.GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL {
			continue
		}
		cloned, _ := proto.Clone(item).(*runtimev1.MediaInputItem)
		if cloned != nil {
			cloned.Ref = nil
			kept = append(kept, cloned)
		}
	}
	return kept
}

func stageLocalImagePlanInputs(requestPlan capabilitydriver.ImageRequestPlan, inputMIMEs map[string]string) []pendingJobBodyInput {
	mimeFor := func(sourceID string) string {
		if m := strings.TrimSpace(inputMIMEs[sourceID]); m != "" {
			return m
		}
		return "image/png"
	}
	var staged []pendingJobBodyInput
	appendInputs := func(refs []capabilitydriver.ImageResolvedInput, initImg *capabilitydriver.ImageResolvedInput, maskImg *capabilitydriver.ImageResolvedInput, controls []capabilitydriver.ImageResolvedInput) {
		if initImg != nil {
			staged = append(staged, newPendingBytesInput(
				mediacustody.RoleSource, mediacustody.MediaKindImage, 0,
				initImg.SourceIdentity, mimeFor(initImg.SourceIdentity), initImg.ImageBytes, int32(initImg.Width), int32(initImg.Height), nil,
			))
		}
		for i, ref := range refs {
			staged = append(staged, newPendingBytesInput(
				mediacustody.RoleReference, mediacustody.MediaKindImage, i,
				ref.SourceIdentity, mimeFor(ref.SourceIdentity), ref.ImageBytes, int32(ref.Width), int32(ref.Height), nil,
			))
		}
		if maskImg != nil {
			staged = append(staged, newPendingBytesInput(
				mediacustody.RoleMask, mediacustody.MediaKindImage, 0,
				maskImg.SourceIdentity, mimeFor(maskImg.SourceIdentity), maskImg.ImageBytes, int32(maskImg.Width), int32(maskImg.Height), nil,
			))
		}
		for i, ctrl := range controls {
			attrs := map[string]string{}
			if strings.TrimSpace(ctrl.ControlType) != "" {
				attrs["control_type"] = strings.TrimSpace(ctrl.ControlType)
			}
			if ctrl.ControlStrength != nil {
				attrs["control_strength"] = strconv.FormatFloat(*ctrl.ControlStrength, 'g', -1, 64)
			}
			staged = append(staged, newPendingBytesInput(
				mediacustody.RoleControl, mediacustody.MediaKindImage, i,
				ctrl.SourceIdentity, mimeFor(ctrl.SourceIdentity), ctrl.ImageBytes, int32(ctrl.Width), int32(ctrl.Height), attrs,
			))
		}
	}
	switch typed := requestPlan.(type) {
	case capabilitydriver.StableDiffusionCPPInstructionEditRequestPlan:
		var initPtr, maskPtr *capabilitydriver.ImageResolvedInput
		if initImg, ok := typed.InitImage(); ok {
			initPtr = &initImg
		}
		if maskImg, ok := typed.MaskImage(); ok {
			maskPtr = &maskImg
		}
		appendInputs(typed.ReferenceImages(), initPtr, maskPtr, typed.ControlImages())
	case capabilitydriver.StableDiffusionCPPControlRequestPlan:
		var initPtr, maskPtr *capabilitydriver.ImageResolvedInput
		if initImg, ok := typed.InitImage(); ok {
			initPtr = &initImg
		}
		if maskImg, ok := typed.MaskImage(); ok {
			maskPtr = &maskImg
		}
		appendInputs(typed.ReferenceImages(), initPtr, maskPtr, typed.ControlImages())
	}
	return staged
}

func (s *Service) resolveLocalImageInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.ImageGenerateScenarioSpec,
) ([]capabilitydriver.ImageResolvedInput, map[string]string, error) {
	if spec == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	specInputs := spec.GetInputs()
	if len(specInputs) == 0 {
		return nil, nil, nil
	}
	inputs := make([]capabilitydriver.ImageResolvedInput, 0, len(specInputs))
	mimes := make(map[string]string, len(specInputs))
	for _, item := range specInputs {
		if item == nil {
			return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
			return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		ref := item.GetRef()
		if ref == nil {
			return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if strings.TrimSpace(ref.GetHttpsUrl()) != "" {
			return nil, nil, grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED,
				grpcerr.ReasonOptions{Message: "local image input requires an explicit Runtime Artifact reference"},
			)
		}
		artifactID := strings.TrimSpace(ref.GetArtifactId())
		if artifactID == "" || artifactID != ref.GetArtifactId() {
			return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
		var role capabilitydriver.ImageResolvedInputRole
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			role = capabilitydriver.ImageResolvedInputRoleInit
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
			role = capabilitydriver.ImageResolvedInputRoleReference
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK:
			role = capabilitydriver.ImageResolvedInputRoleMask
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL:
			role = capabilitydriver.ImageResolvedInputRoleControl
		default:
			return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
		}
		resolved, mime, err := s.resolveLocalImageArtifactInputWithMIME(ctx, head, artifactID, role)
		if err != nil {
			return nil, nil, err
		}
		if mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" {
			return nil, nil, grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("local image artifact MIME %q is not supported by local diffusion", mime)},
			)
		}
		if role == capabilitydriver.ImageResolvedInputRoleControl && item.GetAttributes() != nil {
			if ct := item.GetAttributes().GetControlType(); ct != runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_UNSPECIFIED {
				resolved.ControlType = strings.TrimPrefix(strings.ToLower(ct.String()), "image_control_type_")
			}
			if item.GetAttributes().Strength != nil {
				v := float64(item.GetAttributes().GetStrength())
				resolved.ControlStrength = &v
			}
		}
		inputs = append(inputs, resolved)
		mimes[artifactID] = mime
	}
	return inputs, mimes, nil
}

func (s *Service) resolveLocalImageArtifactInput(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	artifactID string,
	role capabilitydriver.ImageResolvedInputRole,
) (capabilitydriver.ImageResolvedInput, error) {
	input, _, err := s.resolveLocalImageArtifactInputWithMIME(ctx, head, artifactID, role)
	return input, err
}

func (s *Service) resolveLocalImageArtifactInputWithMIME(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	artifactID string,
	role capabilitydriver.ImageResolvedInputRole,
) (capabilitydriver.ImageResolvedInput, string, error) {
	switch role {
	case capabilitydriver.ImageResolvedInputRoleSource,
		capabilitydriver.ImageResolvedInputRoleReference,
		capabilitydriver.ImageResolvedInputRoleInit,
		capabilitydriver.ImageResolvedInputRoleMask,
		capabilitydriver.ImageResolvedInputRoleControl:
	default:
		return capabilitydriver.ImageResolvedInput{}, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
	}
	payload, mime, err := s.resolveOwnedMediaArtifactBytes(ctx, head, artifactID, "image/", runtimeartifact.MaxInlineBytes)
	if err != nil {
		return capabilitydriver.ImageResolvedInput{}, "", err
	}
	sniffedMIME, width, height, err := mediacustody.SniffImageBytes(payload, mime)
	if err != nil {
		return capabilitydriver.ImageResolvedInput{}, "", grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
			err,
			grpcerr.ReasonOptions{Message: "local image artifact failed container sniffing or integrity verification"},
		)
	}
	return capabilitydriver.ImageResolvedInput{
		Role:           role,
		SourceIdentity: artifactID,
		ImageBytes:     payload,
		MIMEType:       sniffedMIME,
		Width:          int(width),
		Height:         int(height),
	}, sniffedMIME, nil
}

// resolveOwnedImageArtifactBytes is the shared image custody boundary for Local
// and admitted Cloud inputs. It authorizes the exact operation and owner before
// reading bounded bytes; execution never reopens the submitted identifier.
func (s *Service) resolveOwnedMediaArtifactBytes(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	artifactID string,
	mediaKind string,
	maxBytes int64,
) ([]byte, string, error) {
	if artifactID == "" {
		return nil, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
	}
	var source *runtimeartifact.ArtifactSource
	if decision, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
		var err error
		source, err = s.openAuthorizedLocalAppArtifact(ctx, decision, artifactID, localAppArtifactOperationInput)
		if err != nil {
			return nil, "", err
		}
	} else {
		if s == nil || s.runtimeArtifacts == nil {
			return nil, "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		var ok bool
		source, ok = s.runtimeArtifacts.Open(ctx, artifactID)
		if !ok {
			return nil, "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		owner := runtimeArtifactOwner(head)
		if owner == nil || source.Record.Owner == nil || source.Record.Owner.RegisteredAppSubject != "" ||
			source.Record.Owner.SubjectUserID != owner.SubjectUserID || source.Record.Owner.AppID != owner.AppID {
			_ = source.Body.Close()
			return nil, "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
	}
	defer func() { _ = source.Body.Close() }()
	record := source.Record
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(record.MimeType)), mediaKind) {
		return nil, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	}
	if record.SizeBytes > maxBytes {
		return nil, "", grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	payload, err := io.ReadAll(io.LimitReader(source.Body, maxBytes+1))
	if err != nil || len(payload) == 0 || int64(len(payload)) != record.SizeBytes {
		if _, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
			return nil, "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		return nil, "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
	}
	return payload, record.MimeType, nil
}

func normalizeLocalImageRequest(
	spec *runtimev1.ImageGenerateScenarioSpec,
	defaults *structpb.Struct,
) (*runtimev1.ImageGenerateScenarioSpec, error) {
	cloned, _ := proto.Clone(spec).(*runtimev1.ImageGenerateScenarioSpec)
	if cloned == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if err := rejectUnsupportedImageBackground(cloned.GetBackground(), defaults); err != nil {
		return nil, err
	}
	if cloned.Seed != nil && (cloned.GetSeed() < -1 || cloned.GetSeed() > math.MaxInt32) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if defaults == nil || len(defaults.GetFields()) == 0 {
		return cloned, nil
	}
	for key, value := range defaults.GetFields() {
		switch key {
		case "background":
			// Checked above for both explicit and default values.
		case "negativePrompt", "negative_prompt":
			if cloned.GetNegativePrompt() == "" {
				text, ok := localImageDefaultString(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.NegativePrompt = text
			}
		case "n":
			if cloned.N == nil {
				number, ok := integerDefault(value)
				if !ok || number < 1 || number > 4 {
					return nil, invalidAppAIConfigError()
				}
				cloned.N = proto.Int32(int32(number))
			}
		case "size":
			if cloned.GetSize() == "" {
				text, ok := localImageDefaultString(value)
				if !ok || !capabilitydriver.StableDiffusionImageSizeSupported(text) {
					return nil, invalidAppAIConfigError()
				}
				cloned.Size = text
			}
		case "aspectRatio", "aspect_ratio":
			if cloned.GetAspectRatio() == "" {
				text, ok := localImageDefaultString(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.AspectRatio = text
			}
		case "quality":
			if cloned.GetQuality() == "" {
				text, ok := localImageDefaultString(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.Quality = text
			}
		case "style":
			if cloned.GetStyle() == "" {
				text, ok := localImageDefaultString(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.Style = text
			}
		case "seed":
			if cloned.Seed == nil {
				number, ok := finiteDefaultNumber(value)
				if !ok || math.Trunc(number) != number || number < -1 || number > math.MaxInt32 {
					return nil, invalidAppAIConfigError()
				}
				cloned.Seed = proto.Int64(int64(number))
			}
		case "outputFormat", "output_format":
			if cloned.GetOutputFormat() == "" {
				text, ok := localImageDefaultString(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.OutputFormat = text
			}
		default:
			return nil, invalidAppAIConfigError()
		}
	}
	return cloned, nil
}

func localImageDefaultString(value *structpb.Value) (string, bool) {
	if value == nil {
		return "", false
	}
	if _, ok := value.GetKind().(*structpb.Value_StringValue); !ok {
		return "", false
	}
	text := strings.TrimSpace(value.GetStringValue())
	return text, text != "" && text == value.GetStringValue()
}

func localImageInvocationError(err error) error {
	var invocationErr *capabilitydriver.InvocationError
	if !errors.As(err, &invocationErr) {
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	}
	switch invocationErr.Kind {
	case capabilitydriver.InvocationFailureInvalidRequest:
		return aidiagnostic.Wrap(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: capabilitydriver.StableDiffusionWireDialect,
		}, invocationErr.Error(), err)
	case capabilitydriver.InvocationFailureInvalidOption:
		return aidiagnostic.Wrap(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.DialectSurface,
			Dialect: capabilitydriver.StableDiffusionWireDialect,
		}, invocationErr.Error(), err)
	case capabilitydriver.InvocationFailureUnsupported:
		return aidiagnostic.Wrap(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED, aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.DialectSurface,
			Dialect: capabilitydriver.StableDiffusionWireDialect,
		}, invocationErr.Error(), err)
	case capabilitydriver.InvocationFailureInvalidBinding:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, err, grpcerr.ReasonOptions{})
	default:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, err, grpcerr.ReasonOptions{})
	}
}

func localImageExecutionError(err error) error {
	return localExecutionError(err)
}

func (s *Service) executeCapturedLocalImage(
	ctx context.Context,
	effective *localImageEffectiveInputs,
	onStart localexecution.ImageExecutionStartFunc,
	onArtifact localexecution.ImageArtifactFunc,
	progress localexecution.ImageProgressFunc,
) (localexecution.ImageResult, error) {
	if s == nil || s.localImageHost.load() == nil {
		return localexecution.ImageResult{}, localImageExecutionError(&localexecution.ExecutionError{
			Kind: localexecution.FailureLoad,
			Err:  fmt.Errorf("local image execution host is unavailable"),
		})
	}
	result, err := s.localImageHost.load().ExecuteImage(ctx, effective.plan, onStart, onArtifact, progress)
	if err != nil {
		if _, ok := grpcerr.ExtractReasonCode(err); ok {
			return result, err
		}
		return result, localImageExecutionError(err)
	}
	return result, nil
}

func localImageArtifact(effective *localImageEffectiveInputs, produced localexecution.ImageArtifact) *runtimev1.ScenarioArtifact {
	if effective == nil || produced.Seed < 0 || produced.Seed > math.MaxInt32 {
		return nil
	}
	metadata := map[string]any{
		"batch_index":     produced.Index,
		"batch_count":     effective.plan.ImageCount(),
		"prompt":          strings.TrimSpace(effective.request.GetPrompt()),
		"negative_prompt": strings.TrimSpace(effective.request.GetNegativePrompt()),
		"size":            strings.TrimSpace(effective.request.GetSize()),
	}
	artifact := nimillm.BinaryArtifact(produced.MediaType, produced.Bytes, metadata)
	artifact.Seed = proto.Int32(int32(produced.Seed))
	nimillm.ApplyImageSpecMetadata(artifact, effective.request)
	return artifact
}

func localImageUsage(result localexecution.ImageResult) *runtimev1.UsageStats {
	if result.ComputeMS <= 0 {
		return nil
	}
	return &runtimev1.UsageStats{ComputeMs: result.ComputeMS}
}
