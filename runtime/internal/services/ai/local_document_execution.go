package ai

import (
	"context"
	"encoding/json"
	"errors"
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
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

type localResolvedDocumentPlan struct {
	Width         uint32                                      `json:"width"`
	Height        uint32                                      `json:"height"`
	ProfileDigest string                                      `json:"profile_digest,omitempty"`
	DriverDigest  string                                      `json:"driver_digest,omitempty"`
	ONNXRuntime   *capabilitydriver.ONNXRuntimeInvocationPlan `json:"onnxruntime,omitempty"`
	LayoutResult  json.RawMessage                             `json:"layout_result,omitempty"`
	OcrResult     json.RawMessage                             `json:"ocr_result,omitempty"`
}

func documentTask(spec *runtimev1.ScenarioSpec) (string, string) {
	if ocr := spec.GetDocumentOcr(); ocr != nil {
		return "document.ocr", ocr.ImageArtifactId
	}
	return "document.layout", spec.GetDocumentLayout().GetImageArtifactId()
}
func validateDocumentSpec(spec *runtimev1.ScenarioSpec) error {
	_, id := documentTask(spec)
	bad := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if id == "" || len(id) > 128 || strings.TrimSpace(id) != id {
		return bad()
	}
	if ocr := spec.GetDocumentOcr(); ocr != nil {
		if len(ocr.Languages) == 0 || len(ocr.Languages) > 8 {
			return bad()
		}
		seen := map[string]bool{}
		for _, l := range ocr.Languages {
			if seen[l] || !capabilitydriver.IsValidDocumentLanguageInput(l) {
				return bad()
			}
			seen[l] = true
		}
	}
	return nil
}
func (s *Service) SetLocalDocumentExecutionHost(host localexecution.DocumentExecutionHost) {
	s.localDocumentHost.store(host)
}

type documentInputs struct {
	assembly     *localResolvedAssembly
	identity     *runtimev1.LoadoutEffectiveInputIdentity
	displayName  string
	stagedInputs []pendingJobBodyInput
}

func (s *Service) captureDocumentInputs(ctx context.Context, head *runtimev1.ScenarioRequestHead, spec *runtimev1.ScenarioSpec) (*documentInputs, error) {
	contract, artifact := documentTask(spec)
	intent, ok := executionintent.FromContext(ctx)
	if !ok {
		var err error
		_, intent, err = s.captureScenarioExecutionIntent(ctx, head, contract)
		if err != nil {
			return nil, err
		}
	}
	if !intent.IsLocal() || intent.CapabilityContract != contract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != contract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	driver, reason := s.capabilityDrivers.Resolve(contract, capabilitydriver.IdentityFromProto(selected.DriverIdentity))
	d, ok := driver.(capabilitydriver.DocumentDriver)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || s.localDocumentHost.load() == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	input, mime, err := s.resolveLocalImageArtifactInputWithMIME(ctx, head, artifact, capabilitydriver.ImageResolvedInputRoleSource)
	if err != nil {
		return nil, err
	}
	w, h, err := localexecution.VisionLocateImageSize(input.ImageBytes)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	plan, err := d.Plan(selected.RecipeID, runtime.GOOS+"/"+runtime.GOARCH, spec, input.ImageBytes, w, h, projectInvocationExactBindings(selected.ExactBindings), invocationExactDependencySources(selected.ExactDependencySources))
	if err != nil {
		if errors.Is(err, capabilitydriver.ErrDocumentInputInvalid) {
			return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
		return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, grpcerr.ReasonOptions{})
	}
	raw, err := protojson.Marshal(spec)
	if err != nil {
		return nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, contract, raw)
	if err != nil {
		return nil, err
	}
	stagedInputs := []pendingJobBodyInput{newPendingBytesInput(
		mediacustody.RoleSource, mediacustody.MediaKindImage, 0,
		artifact, mime, input.ImageBytes, int32(w), int32(h), nil,
	)}
	assembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	assembly.ProcessIdentity.ModelAssetID = plan.Binding.ModelAssetID
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: "document", Document: &localResolvedDocumentPlan{
		Width:         w,
		Height:        h,
		ProfileDigest: plan.ProfileDigest,
		DriverDigest:  plan.DriverDigest,
		ONNXRuntime:   plan.ORT,
	}}
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, err
	}
	return &documentInputs{assembly, identity, selected.DisplayName, stagedInputs}, nil
}
func documentPlanFromAssembly(a *localResolvedAssembly) (*capabilitydriver.DocumentPlan, error) {
	return documentPlanFromAssemblyWithImage(a, nil)
}

func (s *Service) documentPlanForExecution(ctx context.Context, jobID string, a *localResolvedAssembly) (*capabilitydriver.DocumentPlan, error) {
	if a == nil {
		return nil, fmt.Errorf("document assembly is required")
	}
	in, ok := findCapturedInputByRoleKindOrdinal(a.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok {
		return nil, fmt.Errorf("captured document page metadata is missing")
	}
	data, err := s.rehydrateLocalInputBytes(ctx, jobID, a, in)
	if err != nil {
		return nil, fmt.Errorf("rehydrate captured document page: %w", err)
	}
	return documentPlanFromAssemblyWithImage(a, data)
}

func documentPlanFromAssemblyWithImage(a *localResolvedAssembly, imageBytes []byte) (*capabilitydriver.DocumentPlan, error) {
	if a == nil || a.LoadPlan.Kind != "document" || a.LoadPlan.Document == nil || a.Request.Kind != a.CapabilityContract {
		return nil, fmt.Errorf("captured document page is incomplete")
	}
	spec := &runtimev1.ScenarioSpec{}
	if err := protojson.Unmarshal(a.Request.Payload, spec); err != nil {
		return nil, err
	}
	if err := validateDocumentSpec(spec); err != nil {
		return nil, err
	}
	contract, artifactID := documentTask(spec)
	if contract != a.CapabilityContract {
		return nil, fmt.Errorf("document task differs from captured route")
	}
	in, ok := findCapturedInputByRoleKindOrdinal(a.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok || len(a.Inputs) != 1 || in.ArtifactID != artifactID || in.SizeBytes <= 0 || in.SizeBytes > localexecution.MaxVisionLocateImageBytes {
		return nil, fmt.Errorf("captured document page metadata is invalid")
	}
	driver, reason := capabilitydriver.NewProductionRegistry().Resolve(contract, capabilitydriver.Identity{ImplementationID: a.DriverIdentity.ImplementationID, DriverID: a.DriverIdentity.DriverID, DriverDialect: a.DriverIdentity.DriverDialect})
	d, ok := driver.(capabilitydriver.DocumentDriver)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, fmt.Errorf("captured document driver is unavailable")
	}
	load := a.LoadPlan.Document
	plan, err := d.Plan(a.RecipeID, runtime.GOOS+"/"+runtime.GOARCH, spec, imageBytes, load.Width, load.Height, resolvedAssemblyExactBindings(a), resolvedAssemblyExactDependencySources(a))
	if err != nil {
		return nil, err
	}
	if a.ProcessIdentity.ModelAssetID != plan.Binding.ModelAssetID {
		return nil, fmt.Errorf("document load plan changed")
	}
	if plan.Contract == "document.layout" {
		if plan.ORT == nil || load.ONNXRuntime == nil || !reflect.DeepEqual(plan.ORT, load.ONNXRuntime) || load.ProfileDigest != "" || load.DriverDigest != "" {
			return nil, fmt.Errorf("document load plan changed")
		}
	} else {
		if load.ONNXRuntime != nil || plan.ProfileDigest != load.ProfileDigest || plan.DriverDigest != load.DriverDigest {
			return nil, fmt.Errorf("document load plan changed")
		}
	}
	return plan, nil
}

func completedDocumentPageExpectation(a *localResolvedAssembly) (*capabilitydriver.DocumentPlan, error) {
	if a == nil || a.LoadPlan.Kind != "document" || a.LoadPlan.Document == nil || a.LoadPlan.Document.Width == 0 || a.LoadPlan.Document.Height == 0 || a.Request.Kind != a.CapabilityContract {
		return nil, fmt.Errorf("captured document page is incomplete")
	}
	spec := &runtimev1.ScenarioSpec{}
	if err := protojson.Unmarshal(a.Request.Payload, spec); err != nil {
		return nil, err
	}
	if err := validateDocumentSpec(spec); err != nil {
		return nil, err
	}
	contract, artifactID := documentTask(spec)
	if contract != a.CapabilityContract {
		return nil, fmt.Errorf("document task differs from captured route")
	}
	return &capabilitydriver.DocumentPlan{
		Contract:   contract,
		ArtifactID: artifactID,
		Width:      a.LoadPlan.Document.Width,
		Height:     a.LoadPlan.Document.Height,
	}, nil
}

func validatePersistedDocumentAssembly(a *localResolvedAssembly) error {
	expectation, err := completedDocumentPageExpectation(a)
	if err != nil {
		return err
	}
	in, ok := findCapturedInputByRoleKindOrdinal(a.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
	if !ok || len(a.Inputs) != 1 || in.ArtifactID != expectation.ArtifactID || in.SizeBytes <= 0 || in.SizeBytes > localexecution.MaxVisionLocateImageBytes {
		return fmt.Errorf("captured document page metadata is invalid")
	}
	if strings.TrimSpace(a.ProcessIdentity.ModelAssetID) == "" || len(a.ModelAxes) != 1 || a.ModelAxes[0].RequirementID != capabilitydriver.DocumentSlot || !filepath.IsAbs(a.ModelAxes[0].AbsolutePath) || a.ModelAxes[0].ModelAssetID != a.ProcessIdentity.ModelAssetID {
		return fmt.Errorf("captured document model axis is incomplete")
	}
	load := a.LoadPlan.Document
	if expectation.Contract == "document.layout" {
		if load.ONNXRuntime != nil {
			_, err := documentPlanFromAssembly(a)
			return err
		}
		if a.RecipeID != capabilitydriver.LayoutDriver.Recipe ||
			a.DriverIdentity.ImplementationID != capabilitydriver.LayoutDriver.Identity.ImplementationID ||
			a.DriverIdentity.DriverID != capabilitydriver.LayoutDriver.Identity.DriverID ||
			a.DriverIdentity.DriverDialect != capabilitydriver.LayoutDriver.Identity.DriverDialect ||
			strings.TrimSpace(load.ProfileDigest) == "" ||
			strings.TrimSpace(load.DriverDigest) == "" {
			return fmt.Errorf("captured document layout load plan is incomplete")
		}
		matched := false
		for _, source := range a.DependencySources {
			if source.ConsumerScope != capabilitydriver.DocumentConsumerID || source.DependencyFamily != "python.package-set" {
				continue
			}
			if matched || source.SelectedSourceRecordID == "" || !filepath.IsAbs(source.CanonicalRoot) || source.Version == "" || source.Version != load.ProfileDigest || source.Hashes["profile_digest"] != source.Version || source.Hashes["driver_bundle_sha256"] != load.DriverDigest {
				return fmt.Errorf("invalid captured document execution profile")
			}
			matched = true
		}
		if !matched {
			return fmt.Errorf("missing document execution profile")
		}
		return nil
	}
	_, err = documentPlanFromAssembly(a)
	return err
}

func decodeDocumentResultsFromAssembly(a *localResolvedAssembly) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, error) {
	if a == nil || a.LoadPlan.Document == nil {
		return nil, nil, nil
	}
	var layout *runtimev1.DocumentLayoutResult
	if len(a.LoadPlan.Document.LayoutResult) > 0 {
		layout = &runtimev1.DocumentLayoutResult{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(a.LoadPlan.Document.LayoutResult, layout); err != nil {
			return nil, nil, fmt.Errorf("decode document layout result: %w", err)
		}
	}
	var ocr *runtimev1.DocumentOcrResult
	if len(a.LoadPlan.Document.OcrResult) > 0 {
		ocr = &runtimev1.DocumentOcrResult{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(a.LoadPlan.Document.OcrResult, ocr); err != nil {
			return nil, nil, fmt.Errorf("decode document OCR result: %w", err)
		}
	}
	return layout, ocr, nil
}

func cloneDocumentLayoutResult(value *runtimev1.DocumentLayoutResult) *runtimev1.DocumentLayoutResult {
	if value == nil {
		return nil
	}
	return proto.Clone(value).(*runtimev1.DocumentLayoutResult)
}

func cloneDocumentOcrResult(value *runtimev1.DocumentOcrResult) *runtimev1.DocumentOcrResult {
	if value == nil {
		return nil
	}
	return proto.Clone(value).(*runtimev1.DocumentOcrResult)
}

func validateDocumentJobResult(job *runtimev1.ScenarioJob, a *localResolvedAssembly) error {
	layout, ocr, decodeErr := decodeDocumentResultsFromAssembly(a)
	if decodeErr != nil {
		return decodeErr
	}
	isDocument := job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT || job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR
	if !isDocument || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		if layout != nil || ocr != nil {
			return fmt.Errorf("a document result requires a completed document Job")
		}
		return nil
	}
	if len(job.GetArtifacts()) != 0 {
		return fmt.Errorf("document Job has unexpected artifacts")
	}
	plan, err := completedDocumentPageExpectation(a)
	if err != nil {
		return err
	}
	if plan.Contract != scenarioTargetCapability(job.GetScenarioType()) {
		return fmt.Errorf("captured document task differs from the Job type")
	}
	return localexecution.ValidateDocumentResults(plan, layout, ocr)
}
