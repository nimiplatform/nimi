package ai

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

var ocrLanguageID = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,31}$`)

type localResolvedDocumentPlan struct {
	Width         uint32                                      `json:"width"`
	Height        uint32                                      `json:"height"`
	ProfileDigest string                                      `json:"profile_digest,omitempty"`
	DriverDigest  string                                      `json:"driver_digest,omitempty"`
	ONNXRuntime   *capabilitydriver.ONNXRuntimeInvocationPlan `json:"onnxruntime,omitempty"`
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
			if seen[l] || !ocrLanguageID.MatchString(l) {
				return bad()
			}
			seen[l] = true
		}
	}
	return nil
}
func (s *Service) SetLocalDocumentExecutionHost(host localexecution.DocumentExecutionHost) {
	s.localDocumentHost = host
}

type documentInputs struct {
	assembly    *localResolvedAssembly
	identity    *runtimev1.LoadoutEffectiveInputIdentity
	displayName string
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
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || s.localDocumentHost == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	input, err := s.resolveLocalImageArtifactInput(ctx, head, artifact, capabilitydriver.ImageResolvedInputRoleSource)
	if err != nil {
		return nil, err
	}
	w, h, err := localexecution.VisionLocateImageSize(input.ImageBytes)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	plan, err := d.Plan(selected.RecipeID, runtime.GOOS+"/"+runtime.GOARCH, spec, input.ImageBytes, w, h, projectInvocationExactBindings(selected.ExactBindings), invocationExactDependencySources(selected.ExactDependencySources))
	if err != nil {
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
	assembly.Request.BinaryInput = append([]byte(nil), input.ImageBytes...)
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
	return &documentInputs{assembly, identity, selected.DisplayName}, nil
}
func documentPlanFromAssembly(a *localResolvedAssembly) (*capabilitydriver.DocumentPlan, error) {
	if a == nil || a.LoadPlan.Kind != "document" || a.LoadPlan.Document == nil || a.Request.Kind != a.CapabilityContract || len(a.Request.BinaryInput) == 0 || len(a.Request.BinaryInput) > localexecution.MaxVisionLocateImageBytes {
		return nil, fmt.Errorf("captured document page is incomplete")
	}
	spec := &runtimev1.ScenarioSpec{}
	if err := protojson.Unmarshal(a.Request.Payload, spec); err != nil {
		return nil, err
	}
	if err := validateDocumentSpec(spec); err != nil {
		return nil, err
	}
	contract, _ := documentTask(spec)
	if contract != a.CapabilityContract {
		return nil, fmt.Errorf("document task differs from captured route")
	}
	driver, reason := capabilitydriver.NewProductionRegistry().Resolve(contract, capabilitydriver.Identity{ImplementationID: a.DriverIdentity.ImplementationID, DriverID: a.DriverIdentity.DriverID, DriverDialect: a.DriverIdentity.DriverDialect})
	d, ok := driver.(capabilitydriver.DocumentDriver)
	if !ok || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, fmt.Errorf("captured document driver is unavailable")
	}
	load := a.LoadPlan.Document
	plan, err := d.Plan(a.RecipeID, runtime.GOOS+"/"+runtime.GOARCH, spec, a.Request.BinaryInput, load.Width, load.Height, resolvedAssemblyExactBindings(a), resolvedAssemblyExactDependencySources(a))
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
	if len(a.Request.BinaryInput) == 0 || len(a.Request.BinaryInput) > localexecution.MaxVisionLocateImageBytes {
		return fmt.Errorf("captured document page is incomplete")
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

func validateDocumentJobResult(job *runtimev1.ScenarioJob, a *localResolvedAssembly) error {
	isDocument := job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT || job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR
	if !isDocument || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		if job.GetDocumentLayout() != nil || job.GetDocumentOcr() != nil {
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
	return localexecution.ValidateDocumentResults(plan, job.GetDocumentLayout(), job.GetDocumentOcr())
}
