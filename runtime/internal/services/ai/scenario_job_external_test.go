package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const testComfyBasicWorkflowJSON = `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 9007199254740993, "steps": 20, "cfg": 7.5}},
  "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 512, "batch_size": 1}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default prompt"}},
  "9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
}`

const testComfyI2IWorkflowJSON = `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 20}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default prompt"}},
  "10": {"class_type": "LoadImage", "inputs": {"image": "placeholder.png"}},
  "9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
}`

type stubExternalMediaAdapter struct {
	mu          sync.Mutex
	kind        externalexec.AdapterKind
	submitFn    func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error)
	observeFn   func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture, receipt externalexec.ExternalJobReceipt, onProgress externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error)
	cancelFn    func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture, receipt externalexec.ExternalJobReceipt) (externalexec.ExternalCancelOutcome, error)
	collectFn   func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture, obs externalexec.ExternalJobObservation, sink externalexec.ArtifactSink) ([]externalexec.CollectedArtifact, error)
	submitCalls atomic.Int32
	obsCalls    atomic.Int32
	cancelCalls atomic.Int32
	lastCap     *externalexec.MediaJobCapture
	lastEp      externalexec.ResolvedEndpoint
}

func (a *stubExternalMediaAdapter) Kind() externalexec.AdapterKind { return a.kind }

func (a *stubExternalMediaAdapter) CheckEndpoint(_ context.Context, _ externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	return externalexec.EndpointHealth{OK: true, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (a *stubExternalMediaAdapter) DiscoverTargets(_ context.Context, _ externalexec.ResolvedEndpoint, _ string) ([]externalexec.DiscoveredTarget, error) {
	return nil, nil
}

func (a *stubExternalMediaAdapter) SubmitMediaJob(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
	a.submitCalls.Add(1)
	a.mu.Lock()
	a.lastCap = cap
	a.lastEp = ep
	fn := a.submitFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap)
	}
	if cap.OnDispatchPossible != nil {
		if err := cap.OnDispatchPossible(); err != nil {
			return externalexec.ExternalJobReceipt{}, err
		}
	}
	receipt := externalexec.ExternalJobReceipt{
		RemoteJobID:       "remote-prompt-1",
		IdempotencyKey:    cap.IdempotencyKey,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
	}
	if cap.OnReceiptAccepted != nil {
		if err := cap.OnReceiptAccepted(receipt); err != nil {
			return externalexec.ExternalJobReceipt{}, err
		}
	}
	return receipt, nil
}

func (a *stubExternalMediaAdapter) ObserveMediaJob(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture, receipt externalexec.ExternalJobReceipt, onProgress externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
	a.obsCalls.Add(1)
	a.mu.Lock()
	a.lastEp = ep
	fn := a.observeFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap, receipt, onProgress)
	}
	if onProgress != nil {
		onProgress(externalexec.ExternalJobProgress{CurrentStep: 1, TotalSteps: 2, Percent: 50})
	}
	return externalexec.ExternalJobObservation{
		State: externalexec.ExternalJobStateCompleted,
		Outputs: []externalexec.ExternalOutputLocator{
			{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", Filename: "out.png", ExpectedMimeType: "image/png"},
		},
	}, nil
}

func (a *stubExternalMediaAdapter) CancelMediaJob(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture, receipt externalexec.ExternalJobReceipt) (externalexec.ExternalCancelOutcome, error) {
	a.cancelCalls.Add(1)
	a.mu.Lock()
	fn := a.cancelFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap, receipt)
	}
	return externalexec.ExternalCancelOutcome{
		StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED,
		ReasonCode:  runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (a *stubExternalMediaAdapter) CollectMediaArtifacts(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture, obs externalexec.ExternalJobObservation, sink externalexec.ArtifactSink) ([]externalexec.CollectedArtifact, error) {
	a.mu.Lock()
	fn := a.collectFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap, obs, sink)
	}
	art, err := sink.PutStream(ctx, "primary_image", "image/png", bytes.NewReader([]byte("\x89PNG\r\n\x1a\nfake-png-bytes")), 18)
	if err != nil {
		return nil, err
	}
	return []externalexec.CollectedArtifact{art}, nil
}

type externalMediaTestFixture struct {
	svc            *Service
	extSvc         *externalexecservice.Service
	extStore       *externalexecservice.Store
	reg            *externalexec.Registry
	adapter        *stubExternalMediaAdapter
	localStatePath string
	execID         string
	targetBasicID  string
	targetI2IID    string
}

type mediaTestResolver map[string][]string

func (r mediaTestResolver) LookupHost(_ context.Context, host string) ([]string, error) {
	return r[host], nil
}

func newExternalMediaTestFixture(t *testing.T, kind externalexec.AdapterKind, authKind externalexec.AuthKind) *externalMediaTestFixture {
	t.Helper()
	dir := t.TempDir()
	localStatePath := filepath.Join(dir, "runtime", "local-state.json")
	cfg := config.Config{LocalStatePath: localStatePath}
	svc, err := New(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, cfg)
	if err != nil {
		t.Fatalf("ai.New: %v", err)
	}
	registerScenarioJobDrainCleanup(t, svc)
	svc.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())

	adapter := &stubExternalMediaAdapter{kind: kind}
	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(adapter); err != nil {
		t.Fatal(err)
	}
	if err := reg.RegisterMediaJob(kind, adapter); err != nil {
		t.Fatal(err)
	}

	extStore := externalexecservice.NewStoreWithMemorySecrets(filepath.Join(dir, "protected-state"))
	resolver := mediaTestResolver{"cloud.comfy.example": {"93.184.216.34"}}
	extSvc := externalexecservice.New(slog.New(slog.NewTextHandler(io.Discard, nil)), extStore, reg, nil, externalexecservice.WithHostResolver(resolver))
	svc.SetExternalExecutorRegistry(reg)
	svc.SetExternalExecutorService(extSvc)

	baseURL := "http://127.0.0.1:8188"
	locality := externalexec.LocalitySameHost
	token := ""
	if authKind == externalexec.AuthBearerToken {
		token = "comfy-secret-token-xyz-123"
	}
	if kind == externalexec.AdapterComfyAPIV2 {
		baseURL = "https://cloud.comfy.example"
		locality = externalexec.LocalityCloud
	}
	execRec, err := extStore.CreateExecutor(externalexecservice.ExecutorRecord{
		OwnerAccountID: "acct-media",
		DisplayName:    "Test Comfy",
		AdapterKind:    kind,
		Locality:       locality,
		BaseURL:        baseURL,
		AuthKind:       authKind,
	}, token, 64)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}

	basicTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: testComfyBasicWorkflowJSON,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "width", NodeID: "5", InputKey: "width", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "height", NodeID: "5", InputKey: "height", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, RandomizeWhenOmitted: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
	basicValidated, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, nil, basicTpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate basic: %v", err)
	}
	basicTarget, err := extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         execRec.ExecutorID,
		DisplayName:        "Basic SDXL",
		CapabilityContract: aicapabilities.ImageGenerate,
		SupportedFeatures:  basicValidated.SupportedFeatures,
		ContentSHA256:      basicValidated.ContentSHA256,
		ComfyWorkflow:      &basicValidated.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget basic: %v", err)
	}

	i2iTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: testComfyI2IWorkflowJSON,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
	i2iValidated, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, []string{"input.image"}, i2iTpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate i2i: %v", err)
	}
	i2iTarget, err := extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         execRec.ExecutorID,
		DisplayName:        "SDXL I2I",
		CapabilityContract: aicapabilities.ImageGenerate,
		SupportedFeatures:  i2iValidated.SupportedFeatures,
		ContentSHA256:      i2iValidated.ContentSHA256,
		ComfyWorkflow:      &i2iValidated.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget i2i: %v", err)
	}

	return &externalMediaTestFixture{
		svc:            svc,
		extSvc:         extSvc,
		extStore:       extStore,
		reg:            reg,
		adapter:        adapter,
		localStatePath: localStatePath,
		execID:         execRec.ExecutorID,
		targetBasicID:  basicTarget.TargetID,
		targetI2IID:    i2iTarget.TargetID,
	}
}

func waitForScenarioJobStatus(t *testing.T, svc *Service, ctx context.Context, jobID string, want runtimev1.ScenarioJobStatus) *runtimev1.GetScenarioJobResponse {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := svc.GetScenarioJob(ctx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err == nil && resp.GetJob().GetStatus() == want {
			return resp
		}
		time.Sleep(15 * time.Millisecond)
	}
	resp, err := svc.GetScenarioJob(ctx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
	t.Fatalf("timed out waiting for job %s status=%v; last status=%v err=%v", jobID, want, resp.GetJob().GetStatus(), err)
	return nil
}

func waitForExternalObservationIssue(t *testing.T, svc *Service, ctx context.Context, jobID, receipt string, want runtimev1.ReasonCode) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		resp, err := svc.GetScenarioJob(ctx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetScenarioJob: %v", err)
		}
		job := resp.GetJob()
		if resp.GetObservationIssue().GetReasonCode() == want {
			if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
				job.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED ||
				job.GetProviderJobId() != receipt || len(job.GetArtifacts()) != 0 {
				t.Fatalf("denied observation lost accepted receipt or published a result: %v", job)
			}
			return
		}
		if isTerminalScenarioJobStatus(job.GetStatus()) || time.Now().After(deadline) {
			t.Fatalf("want observation issue %v, got %v", want, resp)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func TestExternalAIConfigThreeStateAndOptions(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthBearerToken)
	writeCtx := protectedAppAIConfigPrincipalContext("acct-media", "app.studio")
	readCtx := localAppAIConfigContext("acct-media", "app.studio", accountservice.LocalAppOperationAppAIConfigRead)
	optCtx := localAppAIConfigContext("acct-media", "app.studio", accountservice.LocalAppOperationAppAIConfigOptionsList)

	// 1. Options list ExternalExecutors & ExternalTargets with zero base_url / token / api_prompt_json leakage.
	execOpts, err := f.svc.ListAppAIConfigOptions(optCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_ExternalExecutors{
			ExternalExecutors: &runtimev1.AIConfigExternalExecutorOptionsQuery{CapabilityContract: aicapabilities.ImageGenerate},
		},
	})
	if err != nil {
		t.Fatalf("ListAppAIConfigOptions(ExternalExecutors): %v", err)
	}
	if len(execOpts.GetExternalExecutors().GetOptions()) != 1 {
		t.Fatalf("expected 1 external executor option, got %d", len(execOpts.GetExternalExecutors().GetOptions()))
	}
	rawExecOpts, _ := protojson.Marshal(execOpts)
	if strings.Contains(string(rawExecOpts), "127.0.0.1") || strings.Contains(string(rawExecOpts), "comfy-secret-token-xyz-123") {
		t.Fatalf("executor options leaked secret/origin: %s", string(rawExecOpts))
	}

	targetOpts, err := f.svc.ListAppAIConfigOptions(optCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_ExternalTargets{
			ExternalTargets: &runtimev1.AIConfigExternalTargetOptionsQuery{
				CapabilityContract: aicapabilities.ImageGenerate,
				ExecutorRef:        f.execID,
			},
		},
	})
	if err != nil {
		t.Fatalf("ListAppAIConfigOptions(ExternalTargets): %v", err)
	}
	if len(targetOpts.GetExternalTargets().GetOptions()) != 2 {
		t.Fatalf("expected 2 external target options, got %d", len(targetOpts.GetExternalTargets().GetOptions()))
	}
	rawTargetOpts, _ := protojson.Marshal(targetOpts)
	if strings.Contains(string(rawTargetOpts), "KSampler") || strings.Contains(string(rawTargetOpts), "127.0.0.1") {
		t.Fatalf("target options leaked raw workflow graph or origin: %s", string(rawTargetOpts))
	}

	// 2. Save 3-state AIConfig (Local text.generate + External image.generate) and verify effective selection.
	cfg := appAIConfig("app.studio",
		localAppAIConfigIntent(aicapabilities.TextGenerate),
		&runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: aicapabilities.ImageGenerate,
			Route: &runtimev1.AIConfigCapabilityIntent_External{
				External: &runtimev1.AIConfigExternalIntent{
					ExecutorRef: f.execID,
					TargetRef:   f.targetBasicID,
				},
			},
		},
	)
	saved, err := f.svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config:           cfg,
		ExpectedRevision: "0",
	})
	if err != nil || !saved.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig(external): committed=%v err=%v", saved.GetCommitted(), err)
	}
	got, err := f.svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
	if err != nil {
		t.Fatalf("GetAppAIConfig: %v", err)
	}
	var imgSel *runtimev1.AIConfigEffectiveSelection
	for _, sel := range got.GetEffectiveSelections() {
		if sel.GetCapabilityContract() == aicapabilities.ImageGenerate {
			imgSel = sel
		}
	}
	if imgSel == nil || imgSel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || imgSel.GetExternal() == nil {
		t.Fatalf("expected READY external effective selection, got %+v", imgSel)
	}

	// 3. Disabling executor transitions effective selection to BLOCKED; deleting transitions to MISSING with nil resource.
	disabled := externalexec.StatusDisabled
	if _, err := f.extStore.UpdateExecutor("acct-media", f.execID, externalexecservice.ExecutorMutations{
		Status: &disabled,
	}); err != nil {
		t.Fatalf("disable executor: %v", err)
	}
	gotBlocked, _ := f.svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
	for _, sel := range gotBlocked.GetEffectiveSelections() {
		if sel.GetCapabilityContract() == aicapabilities.ImageGenerate {
			if sel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
				t.Fatalf("expected BLOCKED when disabled, got %v", sel.GetState())
			}
		}
	}
	if _, err := f.extStore.DeleteExecutor("acct-media", f.execID); err != nil {
		t.Fatalf("delete executor: %v", err)
	}
	gotMissing, _ := f.svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
	for _, sel := range gotMissing.GetEffectiveSelections() {
		if sel.GetCapabilityContract() == aicapabilities.ImageGenerate {
			if sel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING || sel.GetExternal() != nil {
				t.Fatalf("expected MISSING with nil resource after delete, got state=%v res=%+v", sel.GetState(), sel.GetExternal())
			}
		}
	}
}

func TestExternalMediaJobSecurityFreezeAndRevocation(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
	basicCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetBasicID,
	})
	i2iCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetI2IID,
	})

	// Seed an owned artifact and a foreign account's artifact.
	ownedArtID := "art-owned-img"
	foreignArtID := "art-foreign-img"
	ownedPNG := encodeExternalTestPNG(t, 10, 20, 30)
	foreignPNG := encodeExternalTestPNG(t, 40, 50, 60)
	_ = f.svc.runtimeArtifacts.Put(ownedArtID, runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    ownedPNG,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.studio", SubjectUserID: "acct-media"},
	})
	_ = f.svc.runtimeArtifacts.Put(foreignArtID, runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    foreignPNG,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.studio", SubjectUserID: "acct-other"},
	})

	// V02.1: Reject raw ReferenceImages URL BEFORE dispatch.
	_, err := f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "cat",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "http://169.254.169.254/latest"),
				},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("expected AI_INPUT_INVALID for ReferenceImages URL, got %v", err)
	}

	// V02.2: Reject input.image BEFORE dispatch when target lacks input.image.
	_, err = f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "cat",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedArtID),
				},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("expected AI_MEDIA_OPTION_UNSUPPORTED when target lacks input.image, got %v", err)
	}

	// V02.3: Reject cross-account / foreign artifact_id BEFORE dispatch.
	_, err = f.svc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "stylize",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, foreignArtID),
				},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN {
		t.Fatalf("expected ARTIFACT_FORBIDDEN for cross-account artifact, got %v", err)
	}
	if f.adapter.submitCalls.Load() != 0 {
		t.Fatalf("adapter should never have been called for rejected inputs, got %d", f.adapter.submitCalls.Load())
	}

	// V02.3b: Owned ReferenceImageArtifactId on i2i target streams exact artifact via OpenInputArtifact.
	var uploadedBytes []byte
	var uploadedMime string
	f.adapter.submitFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		if len(cap.InputArtifacts) != 1 || cap.InputArtifacts[0].ArtifactID != ownedArtID {
			t.Errorf("unexpected frozen input artifacts: %+v", cap.InputArtifacts)
		}
		rc, mime, _, openErr := cap.OpenInputArtifact(ctx, ownedArtID)
		if openErr != nil {
			return externalexec.ExternalJobReceipt{}, openErr
		}
		uploadedBytes, _ = io.ReadAll(rc)
		_ = rc.Close()
		uploadedMime = mime
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "prompt-i2i-1", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	subI2I, err := f.svc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "stylize owned",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedArtID),
				},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(i2i owned): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, subI2I.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if uploadedMime != "image/png" || !bytes.Equal(uploadedBytes, ownedPNG) {
		t.Fatalf("OpenInputArtifact streamed (%q, len=%d), want image/png exact bytes (len=%d)", uploadedMime, len(uploadedBytes), len(ownedPNG))
	}

	// V03: prompt_id persisted via OnReceiptAccepted BEFORE fatal node_errors failure.
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{
			RemoteJobID:       "prompt-node-err-1",
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
			NodeErrors:        map[string]any{"9": "required output failed"},
		}
		_ = cap.OnReceiptAccepted(r)
		return externalexec.ExternalJobReceipt{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	subNodeErr, err := f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "node error test"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(node_err): %v", err)
	}
	nodeErrDone := waitForScenarioJobStatus(t, f.svc, ownerCtx, subNodeErr.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
	if nodeErrDone.GetJob().GetProviderJobId() != "prompt-node-err-1" ||
		nodeErrDone.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
		t.Fatalf("expected persisted ProviderJobId + ACCEPTED after node_errors, got id=%q outcome=%v",
			nodeErrDone.GetJob().GetProviderJobId(), nodeErrDone.GetJob().GetSubmissionOutcome())
	}

	// Editing the endpoint after acceptance must block even the first poll.
	submitGate := make(chan struct{})
	submitted := make(chan struct{})
	pollsBefore := f.adapter.obsCalls.Load()
	var observedPromptJSON string
	f.adapter.submitFn = func(_ context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		observedPromptJSON = cap.FrozenAPIPromptJSON
		_ = cap.OnDispatchPossible()
		receipt := externalexec.ExternalJobReceipt{
			RemoteJobID:       "prompt-freeze-1",
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
		}
		_ = cap.OnReceiptAccepted(receipt)
		close(submitted)
		<-submitGate
		return receipt, nil
	}
	seedZero := int64(0)
	subResp, err := f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "frozen sunrise",
				Size:   "768x512",
				Seed:   &seedZero,
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(basic): %v", err)
	}
	<-submitted
	// Change the generation before the accepted submission returns.
	newURL := "http://127.0.0.1:18188"
	if _, err := f.extStore.UpdateExecutor("acct-media", f.execID, externalexecservice.ExecutorMutations{
		BaseURL: &newURL,
	}); err != nil {
		t.Fatalf("UpdateExecutor base_url: %v", err)
	}
	close(submitGate)

	jobID := subResp.GetJob().GetJobId()
	waitForExternalObservationIssue(t, f.svc, ownerCtx, jobID, "prompt-freeze-1", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	if f.adapter.obsCalls.Load() != pollsBefore {
		t.Fatal("a changed executor admitted a new observation")
	}
	cancel, err := f.svc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: jobID})
	if err != nil || cancel.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED ||
		cancel.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED || f.adapter.cancelCalls.Load() != 0 {
		t.Fatalf("expected local cancellation without remote stop, got %v, %v", cancel, err)
	}
	var parsedGraph map[string]map[string]any
	if err := json.Unmarshal([]byte(observedPromptJSON), &parsedGraph); err != nil {
		t.Fatalf("parse frozen prompt JSON: %v", err)
	}
	if seedVal := parsedGraph["3"]["inputs"].(map[string]any)["seed"]; seedVal != float64(0) {
		t.Fatalf("explicit seed=0 was not preserved, got %v", seedVal)
	}

	// An admitted poll may finish, but an artifact download requires new admission.
	disableGate := make(chan struct{})
	submitted2 := make(chan struct{})
	var collectCalled atomic.Bool
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "prompt-disable-2", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	f.adapter.observeFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		close(submitted2)
		<-disableGate
		return externalexec.ExternalJobObservation{State: externalexec.ExternalJobStateCompleted}, nil
	}
	f.adapter.collectFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobObservation, _ externalexec.ArtifactSink) ([]externalexec.CollectedArtifact, error) {
		collectCalled.Store(true)
		return nil, nil
	}
	subResp2, err := f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "will be disabled"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(disable): %v", err)
	}
	<-submitted2
	disabled := externalexec.StatusDisabled
	if _, err := f.extStore.UpdateExecutor("acct-media", f.execID, externalexecservice.ExecutorMutations{
		Status: &disabled,
	}); err != nil {
		t.Fatalf("disable executor: %v", err)
	}
	close(disableGate)

	waitForExternalObservationIssue(t, f.svc, ownerCtx, subResp2.GetJob().GetJobId(), "prompt-disable-2", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	if collectCalled.Load() {
		t.Fatal("CollectMediaArtifacts was called after executor was disabled!")
	}
}

func TestExternalMediaJobBearerCustodyCancelAndR10RestartRecovery(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyAPIV2, externalexec.AuthBearerToken)
	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
	intentCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetBasicID,
	})

	// 1. Bearer custody captured, NEVER written in plaintext to scenario-jobs.json, and released on terminal COMPLETED!
	var seenToken string
	f.adapter.submitFn = func(_ context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		seenToken = ep.BearerToken
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "v2-job-1", IdempotencyKey: cap.IdempotencyKey, SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	sub1, err := f.svc.SubmitScenarioJob(intentCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "bearer ok"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(bearer): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, sub1.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if seenToken != "comfy-secret-token-xyz-123" {
		t.Fatalf("adapter did not receive bearer token from sealed custody, got %q", seenToken)
	}
	diskBytes, err := os.ReadFile(scenarioJobStorePathForLocalStatePath(f.localStatePath))
	if err != nil {
		t.Fatalf("read scenario-jobs.json: %v", err)
	}
	if strings.Contains(string(diskBytes), "comfy-secret-token-xyz-123") {
		t.Fatal("raw Bearer token was persisted to scenario-jobs.json!")
	}
	// Custody ref cleared after terminal completion.
	if asm, ok := f.svc.scenarioJobs.externalResolvedAssembly(sub1.GetJob().GetJobId()); ok && asm.Capture.CredentialRef != "" {
		t.Fatalf("expected terminal CredentialRef to be released, still %q", asm.Capture.CredentialRef)
	}

	// 2. Honest UNCONFIRMED cancel -> subsequent GetScenarioJob confirms stop -> CONFIRMED.
	cancelStarted := make(chan struct{})
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "v2-cancel-1", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		close(cancelStarted)
		return r, nil
	}
	f.adapter.observeFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		return externalexec.ExternalJobObservation{State: externalexec.ExternalJobStateRunning}, nil
	}
	f.adapter.cancelFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt) (externalexec.ExternalCancelOutcome, error) {
		if f.adapter.cancelCalls.Load() == 1 {
			return externalexec.ExternalCancelOutcome{
				StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
				ReasonCode:  runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			}, nil
		}
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_ACTION_EXECUTED,
		}, nil
	}
	subCancel, err := f.svc.SubmitScenarioJob(intentCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cancel me"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(cancel): %v", err)
	}
	<-cancelStarted
	cancelResp, err := f.svc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: subCancel.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("CancelScenarioJob: %v", err)
	}
	if cancelResp.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
		t.Fatalf("expected honest UNCONFIRMED stop outcome on first cancel, got %v", cancelResp.GetJob().GetStopOutcome())
	}
	// Wait for initial execution goroutine to exit, then GetScenarioJob retries stop observation -> CONFIRMED!
	deadline := time.Now().Add(3 * time.Second)
	confirmed := false
	for time.Now().Before(deadline) {
		got, err := f.svc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subCancel.GetJob().GetJobId()})
		if err == nil && got.GetJob().GetStopOutcome() == runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED {
			confirmed = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !confirmed {
		t.Fatal("expected subsequent GetScenarioJob to confirm remote stop")
	}

	// 3. R10 / V07: Live lost receipt / 422 idempotency_key_reuse stays RUNNING + UNKNOWN + observation_issue (NO REPLAY!),
	//    AND after Runtime restart without remote receipt -> FAILED / AI_EXECUTION_INTERRUPTED / OUTCOME_UNCERTAIN!
	f.adapter.submitCalls.Store(0)
	conflictReason := runtimev1.ReasonCode_AI_MEDIA_IDEMPOTENCY_CONFLICT
	uncertainDone := make(chan struct{})
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		_ = cap.OnDispatchPossible()
		defer close(uncertainDone)
		return externalexec.ExternalJobReceipt{
			IdempotencyKey:    cap.IdempotencyKey,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			ObservationIssue:  &conflictReason,
		}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_IDEMPOTENCY_CONFLICT)
	}
	subUncertain, err := f.svc.SubmitScenarioJob(intentCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:           &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		IdempotencyKey: "v07-anti-replay-key",
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "uncertain submit"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(uncertain): %v", err)
	}
	<-uncertainDone
	// Wait briefly for worker goroutine to settle.
	time.Sleep(30 * time.Millisecond)
	liveGet, err := f.svc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subUncertain.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(live uncertain): %v", err)
	}
	if liveGet.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING {
		t.Fatalf("live uncertain job status = %v, want RUNNING", liveGet.GetJob().GetStatus())
	}
	if liveGet.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN {
		t.Fatalf("live uncertain submission_outcome = %v, want UNKNOWN", liveGet.GetJob().GetSubmissionOutcome())
	}
	if liveGet.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_MEDIA_IDEMPOTENCY_CONFLICT {
		t.Fatalf("live uncertain observation_issue = %v, want AI_MEDIA_IDEMPOTENCY_CONFLICT", liveGet.GetObservationIssue())
	}
	if f.adapter.submitCalls.Load() != 1 {
		t.Fatalf("R10 anti-replay violated: SubmitMediaJob called %d times, want 1", f.adapter.submitCalls.Load())
	}

	// 4. Also create a job WITH a persisted remote receipt that hits a transient poll error before restart ->
	//    after restart, GetScenarioJob MUST recover it to COMPLETED!
	recoverSubmitted := make(chan struct{})
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "v2-survive-restart-99", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		close(recoverSubmitted)
		return r, nil
	}
	f.adapter.observeFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		return externalexec.ExternalJobObservation{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	subRecover, err := f.svc.SubmitScenarioJob(intentCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "survive restart"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(recover): %v", err)
	}
	<-recoverSubmitted
	time.Sleep(50 * time.Millisecond)

	// Simulate Runtime restart by creating a brand-new ai.Service pointing at the SAME localStatePath!
	restartedSvc, err := New(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, config.Config{LocalStatePath: f.localStatePath})
	if err != nil {
		t.Fatalf("restarted ai.New: %v", err)
	}
	restartedSvc.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())
	restartedSvc.SetExternalExecutorRegistry(f.reg)
	restartedSvc.SetExternalExecutorService(f.extSvc)

	// Uncertain job WITHOUT remote receipt MUST be FAILED / AI_EXECUTION_INTERRUPTED / OUTCOME_UNCERTAIN!
	afterRestartUncertain, err := restartedSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subUncertain.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(after restart uncertain): %v", err)
	}
	if afterRestartUncertain.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
		afterRestartUncertain.GetJob().GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED ||
		afterRestartUncertain.GetJob().GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		t.Fatalf("unexpected post-restart uncertain job: status=%v reason=%v interruption=%+v",
			afterRestartUncertain.GetJob().GetStatus(), afterRestartUncertain.GetJob().GetReasonCode(), afterRestartUncertain.GetJob().GetInterruption())
	}

	// Job WITH persisted remote receipt stays RUNNING across restart and converges to COMPLETED on GetScenarioJob!
	f.adapter.observeFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, receipt externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		if receipt.RemoteJobID != "v2-survive-restart-99" {
			t.Errorf("recovered remote job id = %q, want v2-survive-restart-99", receipt.RemoteJobID)
		}
		return externalexec.ExternalJobObservation{
			State: externalexec.ExternalJobStateCompleted,
			Outputs: []externalexec.ExternalOutputLocator{
				{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", Filename: "recovered.png"},
			},
		}, nil
	}
	afterRestartRecovered, err := restartedSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subRecover.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(after restart recovered): %v", err)
	}
	if afterRestartRecovered.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("recovered job status = %v, want COMPLETED (issue=%v)", afterRestartRecovered.GetJob().GetStatus(), afterRestartRecovered.GetObservationIssue())
	}
	if len(afterRestartRecovered.GetJob().GetArtifacts()) != 1 {
		t.Fatalf("recovered job missing artifact: %+v", afterRestartRecovered.GetJob().GetArtifacts())
	}

	// Ensure proto unused import isn't an issue (verify proto.Equal on artifact).
	if !proto.Equal(afterRestartRecovered.GetJob().GetArtifacts()[0], afterRestartRecovered.GetJob().GetArtifacts()[0]) {
		t.Fatal("unreachable")
	}
}

func TestExternalMediaJobVerifierRegressions(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
	basicCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetBasicID,
	})

	// Regression 1: Explicit HTTP 400/401/403/422 REJECTED after OnDispatchPossible()
	// MUST fail cleanly as FAILED + SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED (not trapped RUNNING + UNKNOWN).
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		if err := cap.OnDispatchPossible(); err != nil {
			return externalexec.ExternalJobReceipt{}, err
		}
		return externalexec.ExternalJobReceipt{
			IdempotencyKey:    cap.IdempotencyKey,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED,
		}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	subRej, err := f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "explicit reject"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(explicit reject): %v", err)
	}
	rejDone := waitForScenarioJobStatus(t, f.svc, ownerCtx, subRej.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
	if rejDone.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED {
		t.Fatalf("explicit reject SubmissionOutcome = %v, want REJECTED", rejDone.GetJob().GetSubmissionOutcome())
	}
	if rejDone.GetJob().GetReasonCode() != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("explicit reject ReasonCode = %v, want AI_INPUT_INVALID", rejDone.GetJob().GetReasonCode())
	}

	// Regression 2 + 4: Live observation uses the full live budget (>4m, NOT capped at 30s)
	// and ExternalExecutionCapture records canonical DriverDialect ("external/comfyui_server/v1").
	var liveObserveRemaining time.Duration
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{
			RemoteJobID:       "prompt-live-budget-1",
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
		}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	f.adapter.observeFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		if deadline, ok := ctx.Deadline(); ok {
			liveObserveRemaining = time.Until(deadline)
		}
		return externalexec.ExternalJobObservation{
			State: externalexec.ExternalJobStateCompleted,
			Outputs: []externalexec.ExternalOutputLocator{
				{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", Filename: "ok.png"},
			},
		}, nil
	}
	subBudget, err := f.svc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "live budget check"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(live budget): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, subBudget.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if liveObserveRemaining < 4*time.Minute {
		t.Fatalf("live ObserveMediaJob deadline remaining = %v, want >= 4m (must not prematurely abort at 30s)", liveObserveRemaining)
	}
	asm, ok := f.svc.scenarioJobs.externalResolvedAssembly(subBudget.GetJob().GetJobId())
	if !ok || asm.Capture.DriverDialect != "external/comfyui_server/v1" {
		t.Fatalf("ExternalExecutionCapture.DriverDialect = %q, want external/comfyui_server/v1", asm.Capture.DriverDialect)
	}

	// Regression 3: Multi-binding random seed workflow freezes ONE shared random seed across all seed bindings.
	multiSeedWorkflow := `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 1}},
  "13": {"class_type": "KSampler", "inputs": {"seed": 2}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default"}},
  "9": {"class_type": "SaveImage", "inputs": {"images": ["13", 0]}}
}`
	multiTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: multiSeedWorkflow,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, RandomizeWhenOmitted: true},
			{LogicalField: "seed", NodeID: "13", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, RandomizeWhenOmitted: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
	validatedMulti, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, nil, multiTpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate multi-seed: %v", err)
	}
	multiTarget, err := f.extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         f.execID,
		DisplayName:        "Multi-Sampler SDXL",
		CapabilityContract: aicapabilities.ImageGenerate,
		SupportedFeatures:  validatedMulti.SupportedFeatures,
		ContentSHA256:      validatedMulti.ContentSHA256,
		ComfyWorkflow:      &validatedMulti.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget multi-seed: %v", err)
	}
	multiCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   multiTarget.TargetID,
	})
	var capturedMultiPrompt string
	var capturedResolvedSeed *int64
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		capturedMultiPrompt = cap.FrozenAPIPromptJSON
		capturedResolvedSeed = cap.ResolvedSeed
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "prompt-multi-seed", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	subMulti, err := f.svc.SubmitScenarioJob(multiCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "two samplers one seed"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(multi-seed): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, subMulti.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if capturedResolvedSeed == nil {
		t.Fatal("expected non-nil ResolvedSeed when omitted with RandomizeWhenOmitted")
	}
	dec := json.NewDecoder(strings.NewReader(capturedMultiPrompt))
	dec.UseNumber()
	var multiGraph map[string]map[string]any
	if err := dec.Decode(&multiGraph); err != nil {
		t.Fatalf("decode multi-seed prompt JSON: %v", err)
	}
	seed3, err3 := multiGraph["3"]["inputs"].(map[string]any)["seed"].(json.Number).Int64()
	seed13, err13 := multiGraph["13"]["inputs"].(map[string]any)["seed"].(json.Number).Int64()
	if err3 != nil || err13 != nil {
		t.Fatalf("seed decode errors: %v / %v", err3, err13)
	}
	if seed3 != seed13 || seed3 != *capturedResolvedSeed {
		t.Fatalf("multi-binding seeds diverged: node3=%d node13=%d resolved=%d", seed3, seed13, *capturedResolvedSeed)
	}
}

func TestExternalVideoControlsValidationAndExecution(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")

	const videoT2VWorkflowJSON = `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 20}},
  "5": {"class_type": "EmptyMochiLatentVideo", "inputs": {"width": 832, "height": 480, "length": 49}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default video prompt"}},
  "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "default neg"}},
  "9": {"class_type": "SaveVideo", "inputs": {"video": ["3", 0], "fps": 16, "duration": 3}}
}`
	const videoMinimalWorkflowJSON = `{
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default video prompt"}},
  "9": {"class_type": "SaveVideo", "inputs": {"video": ["6", 0]}}
}`
	const videoI2VWorkflowJSON = `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 42}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default i2v prompt"}},
  "10": {"class_type": "LoadImage", "inputs": {"image": "start.png"}},
  "9": {"class_type": "SaveVideo", "inputs": {"video": ["3", 0]}}
}`

	t2vTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: videoT2VWorkflowJSON,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "negative_prompt", NodeID: "7", InputKey: "text", ValueType: externalexec.ComfyValueString},
			{LogicalField: "width", NodeID: "5", InputKey: "width", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "height", NodeID: "5", InputKey: "height", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "frames", NodeID: "5", InputKey: "length", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "fps", NodeID: "9", InputKey: "fps", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "duration_sec", NodeID: "9", InputKey: "duration", ValueType: externalexec.ComfyValueInt64},
			{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, RandomizeWhenOmitted: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
		},
	}
	t2vValidated, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.VideoGenerate, nil, t2vTpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate t2v: %v", err)
	}
	t2vTarget, err := f.extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         f.execID,
		DisplayName:        "Wan T2V",
		CapabilityContract: aicapabilities.VideoGenerate,
		SupportedFeatures:  t2vValidated.SupportedFeatures,
		ContentSHA256:      t2vValidated.ContentSHA256,
		ComfyWorkflow:      &t2vValidated.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget t2v: %v", err)
	}

	minTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: videoMinimalWorkflowJSON,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
		},
	}
	minValidated, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.VideoGenerate, nil, minTpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate min: %v", err)
	}
	minTarget, err := f.extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         f.execID,
		DisplayName:        "Minimal T2V",
		CapabilityContract: aicapabilities.VideoGenerate,
		SupportedFeatures:  minValidated.SupportedFeatures,
		ContentSHA256:      minValidated.ContentSHA256,
		ComfyWorkflow:      &minValidated.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget min: %v", err)
	}

	i2vTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: videoI2VWorkflowJSON,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "first_frame.image.0", NodeID: "10", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
		},
	}
	i2vValidated, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.VideoGenerate, []string{"input.image"}, i2vTpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate i2v: %v", err)
	}
	i2vTarget, err := f.extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         f.execID,
		DisplayName:        "Wan I2V",
		CapabilityContract: aicapabilities.VideoGenerate,
		SupportedFeatures:  i2vValidated.SupportedFeatures,
		ContentSHA256:      i2vValidated.ContentSHA256,
		ComfyWorkflow:      &i2vValidated.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget i2v: %v", err)
	}

	t2vCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.VideoGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   t2vTarget.TargetID,
	})
	minCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.VideoGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   minTarget.TargetID,
	})
	i2vCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.VideoGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   i2vTarget.TargetID,
	})

	ownedImgID := "art-owned-video-ref"
	ownedAudioID := "art-owned-audio-ref"
	firstFramePNG := encodeExternalTestPNG(t, 70, 80, 90)
	_ = f.svc.runtimeArtifacts.Put(ownedImgID, runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    firstFramePNG,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.studio", SubjectUserID: "acct-media"},
	})
	_ = f.svc.runtimeArtifacts.Put(ownedAudioID, runtimeartifact.ArtifactRecord{
		MimeType: "audio/mpeg",
		Bytes:    []byte("ID3fake-mp3"),
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.studio", SubjectUserID: "acct-media"},
	})

	i32 := func(v int32) *int32 { return &v }
	i64 := func(v int64) *int64 { return &v }
	boolPtr := func(v bool) *bool { return &v }
	mediaArtInput := mediaInputArtifact

	// Fail-closed pre-dispatch rejection matrix (adapter.submitCalls MUST stay 0).
	rejectCases := []struct {
		name       string
		ctx        context.Context
		spec       *runtimev1.VideoGenerateScenarioSpec
		wantReason runtimev1.ReasonCode
	}{
		{
			name: "unbound_frames",
			ctx:  minCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{Frames: i32(33)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unbound_fps",
			ctx:  minCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{Fps: i32(24)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unbound_duration_sec",
			ctx:  minCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{DurationSeconds: i32(5)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unbound_seed",
			ctx:  minCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{Seed: i64(7)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unbound_resolution",
			ctx:  minCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{Resolution: "1280x720"},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unbound_negative_prompt",
			ctx:  minCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:         "ocean",
				Mode:           runtimev1.VideoMode_VIDEO_MODE_T2V,
				NegativePrompt: "blurry",
				Options:        &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_ratio",
			ctx:  t2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{Ratio: "16:9"},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_generate_audio",
			ctx:  t2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{GenerateAudio: boolPtr(true)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_watermark",
			ctx:  t2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{Watermark: boolPtr(false)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_camera_fixed",
			ctx:  t2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{CameraFixed: boolPtr(true)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_return_last_frame",
			ctx:  t2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "ocean",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{ReturnLastFrame: boolPtr(true)},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_mode_i2v_first_last",
			ctx:  i2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedImgID),
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedImgID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "i2v_mode_on_t2v_only_target",
			ctx:  t2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedImgID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_role_reference_video",
			ctx:  i2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_VIDEO, ownedImgID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "unsupported_role_reference_audio",
			ctx:  i2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, ownedAudioID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "multiple_artifacts_unsupported",
			ctx:  i2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedImgID),
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedImgID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		},
		{
			name: "raw_image_url_rejected",
			ctx:  i2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/frame.png"),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_AI_INPUT_INVALID,
		},
		{
			name: "non_image_artifact_mime_rejected",
			ctx:  i2vCtx,
			spec: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "ocean",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedAudioID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
			wantReason: runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
		},
	}

	for _, tc := range rejectCases {
		t.Run("reject_"+tc.name, func(t *testing.T) {
			_, err := f.svc.SubmitScenarioJob(tc.ctx, &runtimev1.SubmitScenarioJobRequest{
				Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
				ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
				Spec:         &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{VideoGenerate: tc.spec}},
			})
			if err == nil {
				t.Fatalf("expected %s to fail closed", tc.name)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != tc.wantReason {
				t.Fatalf("%s reason = %v (ok=%v), want %v (err=%v)", tc.name, reason, ok, tc.wantReason, err)
			}
		})
	}
	if f.adapter.submitCalls.Load() != 0 {
		t.Fatalf("adapter should never be invoked for rejected video requests, got %d calls", f.adapter.submitCalls.Load())
	}

	// Positive T2V execution (frames + fps + resolution + explicit seed=0) and collects video/mp4.
	var capturedT2VPrompt string
	f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		capturedT2VPrompt = cap.FrozenAPIPromptJSON
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "prompt-vid-t2v", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	f.adapter.observeFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		return externalexec.ExternalJobObservation{
			State: externalexec.ExternalJobStateCompleted,
			Outputs: []externalexec.ExternalOutputLocator{
				{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", Filename: "clip.mp4", ExpectedMimeType: "video/mp4"},
			},
		}, nil
	}
	f.adapter.collectFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobObservation, sink externalexec.ArtifactSink) ([]externalexec.CollectedArtifact, error) {
		payload := []byte("\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom\x00\x00\x00\x08moov")
		art, err := sink.PutStream(ctx, "result_video", "video/mp4", bytes.NewReader(payload), int64(len(payload)))
		if err != nil {
			return nil, err
		}
		return []externalexec.CollectedArtifact{art}, nil
	}

	subT2V, err := f.svc.SubmitScenarioJob(t2vCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{
			VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:         "alpine train crossing bridge",
				NegativePrompt: "flicker",
				Mode:           runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{
					Resolution: "1280x720",
					Frames:     i32(81),
					Fps:        i32(24),
					Seed:       i64(0),
				},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(video t2v): %v", err)
	}
	t2vDone := waitForScenarioJobStatus(t, f.svc, ownerCtx, subT2V.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if len(t2vDone.GetJob().GetArtifacts()) != 1 || t2vDone.GetJob().GetArtifacts()[0].GetMimeType() != "video/mp4" {
		t.Fatalf("unexpected T2V video artifacts: %+v", t2vDone.GetJob().GetArtifacts())
	}
	dec := json.NewDecoder(strings.NewReader(capturedT2VPrompt))
	dec.UseNumber()
	var t2vGraph map[string]map[string]any
	if err := dec.Decode(&t2vGraph); err != nil {
		t.Fatalf("decode t2v frozen prompt: %v", err)
	}
	node5 := t2vGraph["5"]["inputs"].(map[string]any)
	node9 := t2vGraph["9"]["inputs"].(map[string]any)
	node3 := t2vGraph["3"]["inputs"].(map[string]any)
	if node5["width"].(json.Number).String() != "1280" ||
		node5["height"].(json.Number).String() != "720" ||
		node5["length"].(json.Number).String() != "81" ||
		node9["fps"].(json.Number).String() != "24" ||
		node3["seed"].(json.Number).String() != "0" {
		t.Fatalf("unexpected frozen T2V bindings: node5=%v node9=%v node3=%v", node5, node9, node3)
	}

	// Positive T2V execution with duration_sec (mutually exclusive with frames per r075).
	subDur, err := f.svc.SubmitScenarioJob(t2vCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{
			VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "sunset over lake",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{DurationSeconds: i32(4)},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(video duration_sec): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, subDur.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	decDur := json.NewDecoder(strings.NewReader(capturedT2VPrompt))
	decDur.UseNumber()
	var durGraph map[string]map[string]any
	if err := decDur.Decode(&durGraph); err != nil {
		t.Fatalf("decode duration frozen prompt: %v", err)
	}
	if durGraph["9"]["inputs"].(map[string]any)["duration"].(json.Number).String() != "4" {
		t.Fatalf("duration_sec not frozen into node 9: %v", durGraph["9"]["inputs"])
	}

	// Positive I2V execution with owned image ArtifactRef.
	var i2vUploaded []byte
	f.adapter.submitFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		rc, _, _, openErr := cap.OpenInputArtifact(ctx, ownedImgID)
		if openErr != nil {
			return externalexec.ExternalJobReceipt{}, openErr
		}
		i2vUploaded, _ = io.ReadAll(rc)
		_ = rc.Close()
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "prompt-vid-i2v", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}
	subI2V, err := f.svc.SubmitScenarioJob(i2vCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{
			VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
				Prompt: "camera pans gently",
				Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
				Inputs: []*runtimev1.MediaInputItem{
					mediaArtInput(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, ownedImgID),
				},
				Options: &runtimev1.VideoGenerationOptions{},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(video i2v): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, subI2V.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if !bytes.Equal(i2vUploaded, firstFramePNG) {
		t.Fatalf("I2V uploaded bytes len=%d, want exact first-frame artifact len=%d", len(i2vUploaded), len(firstFramePNG))
	}
}

func TestExternalMediaJobPhysicalSchedulerBucketing(t *testing.T) {
	t.Run("same_host_comfyui_serializes_cap_1", func(t *testing.T) {
		f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
		ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
		ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
			CapabilityContract:  aicapabilities.ImageGenerate,
			Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
			ExternalExecutorRef: f.execID,
			ExternalTargetRef:   f.targetBasicID,
		})

		var inFlight, maxInFlight atomic.Int32
		firstEntered := make(chan struct{})
		releaseFirst := make(chan struct{})
		var firstOnce sync.Once

		f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
			cur := inFlight.Add(1)
			for {
				prev := maxInFlight.Load()
				if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
					break
				}
			}
			firstOnce.Do(func() {
				close(firstEntered)
				<-releaseFirst
			})
			_ = cap.OnDispatchPossible()
			r := externalexec.ExternalJobReceipt{RemoteJobID: "remote-" + cap.JobID, SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
			_ = cap.OnReceiptAccepted(r)
			return r, nil
		}
		f.adapter.observeFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
			defer inFlight.Add(-1)
			return externalexec.ExternalJobObservation{
				State: externalexec.ExternalJobStateCompleted,
				Outputs: []externalexec.ExternalOutputLocator{
					{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", Filename: "out.png"},
				},
			}, nil
		}

		sub1, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "same-host 1"},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(1): %v", err)
		}
		<-firstEntered

		sub2, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "same-host 2"},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(2): %v", err)
		}
		time.Sleep(60 * time.Millisecond)
		if got := maxInFlight.Load(); got != 1 {
			t.Fatalf("same_host ComfyUI max in-flight = %d, want 1 (must serialize on external:same_host)", got)
		}
		close(releaseFirst)

		waitForScenarioJobStatus(t, f.svc, ownerCtx, sub1.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
		waitForScenarioJobStatus(t, f.svc, ownerCtx, sub2.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
		if got := maxInFlight.Load(); got != 1 {
			t.Fatalf("same_host ComfyUI final max in-flight = %d, want 1", got)
		}
	})

	t.Run("cloud_comfyui_runs_concurrently", func(t *testing.T) {
		f := newExternalMediaTestFixture(t, externalexec.AdapterComfyAPIV2, externalexec.AuthBearerToken)
		ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
		ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
			CapabilityContract:  aicapabilities.ImageGenerate,
			Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
			ExternalExecutorRef: f.execID,
			ExternalTargetRef:   f.targetBasicID,
		})

		var inFlight, maxInFlight atomic.Int32
		bothEntered := make(chan struct{})
		releaseAll := make(chan struct{})
		var enteredOnce sync.Once

		f.adapter.submitFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
			cur := inFlight.Add(1)
			for {
				prev := maxInFlight.Load()
				if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
					break
				}
			}
			if cur >= 2 {
				enteredOnce.Do(func() { close(bothEntered) })
			}
			<-releaseAll
			_ = cap.OnDispatchPossible()
			r := externalexec.ExternalJobReceipt{RemoteJobID: "remote-" + cap.JobID, SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
			_ = cap.OnReceiptAccepted(r)
			return r, nil
		}
		f.adapter.observeFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
			defer inFlight.Add(-1)
			return externalexec.ExternalJobObservation{
				State: externalexec.ExternalJobStateCompleted,
				Outputs: []externalexec.ExternalOutputLocator{
					{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", Filename: "out.png"},
				},
			}, nil
		}

		sub1, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cloud 1"},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(cloud 1): %v", err)
		}
		sub2, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cloud 2"},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(cloud 2): %v", err)
		}

		select {
		case <-bothEntered:
		case <-time.After(2 * time.Second):
			close(releaseAll)
			t.Fatalf("timed out waiting for two cloud ComfyUI jobs to run concurrently (maxInFlight=%d)", maxInFlight.Load())
		}
		close(releaseAll)

		waitForScenarioJobStatus(t, f.svc, ownerCtx, sub1.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
		waitForScenarioJobStatus(t, f.svc, ownerCtx, sub2.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
		if got := maxInFlight.Load(); got < 2 {
			t.Fatalf("cloud ComfyUI max in-flight = %d, want >= 2", got)
		}
	})
}

func TestReleaseExternalCredentialCustodyPreservesActiveAndUnconfirmedCancel(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthBearerToken)
	enteredObserve := make(chan struct{})
	releaseObserve := make(chan struct{})
	f.adapter.observeFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt, _ externalexec.ProgressFunc) (externalexec.ExternalJobObservation, error) {
		select {
		case <-enteredObserve:
		default:
			close(enteredObserve)
		}
		select {
		case <-releaseObserve:
		case <-ctx.Done():
			return externalexec.ExternalJobObservation{}, ctx.Err()
		}
		return externalexec.ExternalJobObservation{State: externalexec.ExternalJobStateCompleted}, nil
	}
	f.adapter.cancelFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.MediaJobCapture, _ externalexec.ExternalJobReceipt) (externalexec.ExternalCancelOutcome, error) {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		}, nil
	}

	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetBasicID,
	})
	sub, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "guard sealed creds"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob: %v", err)
	}
	jobID := sub.GetJob().GetJobId()

	select {
	case <-enteredObserve:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for external job to enter ObserveMediaJob")
	}

	assembly, ok := f.svc.scenarioJobs.externalResolvedAssembly(jobID)
	if !ok || assembly == nil || assembly.Capture == nil || assembly.Capture.CredentialRef == "" {
		t.Fatalf("expected sealed credential ref on active external job, got %+v", assembly)
	}
	credRef := assembly.Capture.CredentialRef

	// 1. Active RUNNING job MUST NOT release sealed credentials.
	if err := f.svc.releaseExternalCredentialCustodyForJobDurably(jobID); err != nil {
		t.Fatalf("release during RUNNING: %v", err)
	}
	if _, err := f.extStore.OpenJobCredential("acct-media", f.execID, jobID, credRef, externalexec.AuthBearerToken); err != nil {
		t.Fatalf("sealed credential was destroyed during active RUNNING job: %v", err)
	}

	// 2. Cancel with STOP_OUTCOME_UNCONFIRMED + remote recovery handle MUST retain sealed credentials.
	if _, err := f.svc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: jobID, Reason: "cancel unconfirmed"}); err != nil {
		t.Fatalf("CancelScenarioJob: %v", err)
	}
	close(releaseObserve)
	waitScenarioJobWorkExit(t, f.svc.scenarioJobs, jobID)
	canceled := waitForScenarioJobStatus(t, f.svc, ownerCtx, jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED)
	if canceled.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
		t.Fatalf("StopOutcome = %v, want UNCONFIRMED", canceled.GetJob().GetStopOutcome())
	}
	if err := f.svc.releaseExternalCredentialCustodyForJobDurably(jobID); err != nil {
		t.Fatalf("release during STOP_OUTCOME_UNCONFIRMED: %v", err)
	}
	if _, err := f.extStore.OpenJobCredential("acct-media", f.execID, jobID, credRef, externalexec.AuthBearerToken); err != nil {
		t.Fatalf("sealed credential was destroyed during STOP_OUTCOME_UNCONFIRMED with recovery handle: %v", err)
	}

	// 3. Once StopOutcome becomes CONFIRMED, releaseExternalCredentialCustodyForJobDurably deletes sealed credentials.
	f.svc.scenarioJobs.mu.Lock()
	f.svc.scenarioJobs.jobs[jobID].job.StopOutcome = runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED
	f.svc.scenarioJobs.mu.Unlock()
	if err := f.svc.releaseExternalCredentialCustodyForJobDurably(jobID); err != nil {
		t.Fatalf("release after STOP_OUTCOME_CONFIRMED: %v", err)
	}
	if _, err := f.extStore.OpenJobCredential("acct-media", f.execID, jobID, credRef, externalexec.AuthBearerToken); err == nil {
		t.Fatal("expected sealed credential to be released once cancel stop was confirmed")
	}
}

func TestCollectExternalMediaPreservesStagedArtifactsWhenResultCandidateRetained(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthBearerToken)
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	f.svc.scenarioJobs = store
	bodies, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.svc.SetRuntimeArtifactStore(bodies)

	store.persistenceFailure = func(attempt scenarioJobPersistenceAttempt) error {
		if attempt.Status == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			return io.ErrShortWrite
		}
		return nil
	}

	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetBasicID,
	})
	sub, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "retain staged candidate"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob: %v", err)
	}
	jobID := sub.GetJob().GetJobId()

	deadline := time.Now().Add(5 * time.Second)
	for !store.hasResultCandidate(jobID) {
		if time.Now().After(deadline) {
			j, _ := store.get(jobID)
			t.Fatalf("timed out waiting for external resultCandidate: %+v", j)
		}
		time.Sleep(5 * time.Millisecond)
	}
	waitScenarioJobWorkExit(t, store, jobID)

	// Clear injected persistence failure and verify retained staged artifact publishes cleanly on GetScenarioJob!
	store.persistenceFailure = nil
	recovered, err := f.svc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
	if err != nil {
		t.Fatalf("GetScenarioJob recovery failed: %v", err)
	}
	if recovered.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("recovered status = %v, want COMPLETED", recovered.GetJob().GetStatus())
	}
	if len(recovered.GetJob().GetArtifacts()) != 1 {
		t.Fatalf("recovered artifacts = %+v, want 1", recovered.GetJob().GetArtifacts())
	}
	artID := recovered.GetJob().GetArtifacts()[0].GetArtifactId()
	if _, visible := bodies.Stat(artID); !visible {
		t.Fatalf("staged artifact %q was prematurely deleted despite retained resultCandidate", artID)
	}
}

func TestSubmitExternalMediaMaskFirstCustodyBindingOrder(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")

	maskFirstWorkflowJSON := `{
		"3": {"class_type": "KSampler", "inputs": {"seed": 7, "steps": 6, "positive": ["6", 0]}},
		"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default"}},
		"10": {"class_type": "LoadImage", "inputs": {"image": "ref0.png"}},
		"11": {"class_type": "LoadImage", "inputs": {"image": "ref1.png"}},
		"12": {"class_type": "LoadImage", "inputs": {"image": "mask0.png"}},
		"9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
	}`
	tpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: maskFirstWorkflowJSON,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
			{LogicalField: "reference.image.1", NodeID: "11", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
			{LogicalField: "mask.image.0", NodeID: "12", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
	validated, err := externalexec.ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, nil, tpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate(mask-first): %v", err)
	}
	target, err := f.extStore.SaveTarget(externalexecservice.TargetRecord{
		OwnerAccountID:     "acct-media",
		ExecutorID:         f.execID,
		DisplayName:        "Inpaint Multi-Ref",
		CapabilityContract: aicapabilities.ImageGenerate,
		SupportedFeatures:  validated.SupportedFeatures,
		ContentSHA256:      validated.ContentSHA256,
		ComfyWorkflow:      &validated.Template,
	})
	if err != nil {
		t.Fatalf("SaveTarget(mask-first): %v", err)
	}

	maskPayload := encodeExternalTestPNG(t, 255, 0, 0)
	ref0Payload := encodeExternalTestPNG(t, 0, 255, 0)
	ref1Payload := encodeExternalTestPNG(t, 0, 0, 255)
	owner := &runtimeartifact.ArtifactOwner{AppID: "app.studio", SubjectUserID: "acct-media"}
	_ = f.svc.runtimeArtifacts.Put("art-mask-0", runtimeartifact.ArtifactRecord{MimeType: "image/png", Bytes: maskPayload, Owner: owner})
	_ = f.svc.runtimeArtifacts.Put("art-ref-0", runtimeartifact.ArtifactRecord{MimeType: "image/png", Bytes: ref0Payload, Owner: owner})
	_ = f.svc.runtimeArtifacts.Put("art-ref-1", runtimeartifact.ArtifactRecord{MimeType: "image/png", Bytes: ref1Payload, Owner: owner})

	observedBySlot := make(map[string][]byte)
	var observedMu sync.Mutex
	f.adapter.submitFn = func(ctx context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.MediaJobCapture) (externalexec.ExternalJobReceipt, error) {
		for _, ref := range cap.InputArtifacts {
			openID := strings.TrimSpace(ref.CustodyBodyID)
			if openID == "" {
				return externalexec.ExternalJobReceipt{}, fmt.Errorf("missing CustodyBodyID for slot %s", ref.LogicalField)
			}
			rc, _, _, openErr := cap.OpenInputArtifact(ctx, openID)
			if openErr != nil {
				return externalexec.ExternalJobReceipt{}, openErr
			}
			data, readErr := io.ReadAll(rc)
			_ = rc.Close()
			if readErr != nil {
				return externalexec.ExternalJobReceipt{}, readErr
			}
			observedMu.Lock()
			observedBySlot[ref.LogicalField] = data
			observedMu.Unlock()
		}
		_ = cap.OnDispatchPossible()
		r := externalexec.ExternalJobReceipt{RemoteJobID: "prompt-mask-first", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED}
		_ = cap.OnReceiptAccepted(r)
		return r, nil
	}

	ctx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   target.TargetID,
	})
	// Submit MASK BEFORE the 2 REFERENCE images to verify CustodyBodyID binds by (role, media_kind, ordinal).
	sub, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "inpaint mask-first",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-mask-0"),
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-ref-0"),
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-ref-1"),
				},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(mask-first): %v", err)
	}
	waitForScenarioJobStatus(t, f.svc, ownerCtx, sub.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)

	observedMu.Lock()
	defer observedMu.Unlock()
	if !bytes.Equal(observedBySlot["mask.image"], maskPayload) {
		t.Fatalf("mask.image bytes = %q, want %q", string(observedBySlot["mask.image"]), string(maskPayload))
	}
	if !bytes.Equal(observedBySlot["reference.image.0"], ref0Payload) {
		t.Fatalf("reference.image.0 bytes = %q, want %q", string(observedBySlot["reference.image.0"]), string(ref0Payload))
	}
	if !bytes.Equal(observedBySlot["reference.image.1"], ref1Payload) {
		t.Fatalf("reference.image.1 bytes = %q, want %q", string(observedBySlot["reference.image.1"]), string(ref1Payload))
	}
}

func encodeExternalTestPNG(t *testing.T, r, g, b uint8) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	c := color.RGBA{R: r, G: g, B: b, A: 255}
	for y := 0; y < 2; y++ {
		for x := 0; x < 2; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode test PNG: %v", err)
	}
	return buf.Bytes()
}

func TestSubmitExternalMediaRejectsSourceToReferenceRebinding(t *testing.T) {
	f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
	ownerCtx := scenarioJobUserContext("app.studio", "acct-media")
	i2iCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: f.execID,
		ExternalTargetRef:   f.targetI2IID, // declares ONLY reference.image.0
	})
	_ = f.svc.runtimeArtifacts.Put("art-source-only", runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    encodeExternalTestPNG(t, 12, 34, 56),
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.studio", SubjectUserID: "acct-media"},
	})

	_, err := f.svc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.studio", SubjectUserId: "acct-media"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "must not rebind source to reference",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-source-only"),
				},
			},
		}},
	})
	if err == nil {
		t.Fatal("expected SOURCE input against reference.image.0-only ComfyUI target to fail closed")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("reason = %v (ok=%v err=%v), want AI_MEDIA_OPTION_UNSUPPORTED", reason, ok, err)
	}
	if f.adapter.submitCalls.Load() != 0 {
		t.Fatalf("adapter submit calls = %d, want 0", f.adapter.submitCalls.Load())
	}
}
