package ai

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/comfyui"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/ollama"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
	"google.golang.org/protobuf/types/known/structpb"
)

var (
	e2ePNGBytes  = e2eEncodedPNG(25)
	e2ePNGBytes2 = e2eEncodedPNG(180)
)

func e2eEncodedPNG(shade byte) []byte {
	img := image.NewGray(image.Rect(0, 0, 1, 1))
	img.Pix[0] = shade
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		panic(err)
	}
	return buf.Bytes()
}

func e2eDesktopPrincipalContext(accountID string) context.Context {
	return authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: accountID})
}

func e2eDefaultComfyObjectInfo() string {
	return `{
		"CheckpointLoaderSimple": {},
		"EmptyLatentImage": {},
		"CLIPTextEncode": {},
		"KSampler": {},
		"VAEDecode": {},
		"VAEEncode": {},
		"SaveImage": {},
		"LoadImage": {},
		"SideBranchNode": {}
	}`
}

type e2eStack struct {
	dir            string
	localStatePath string
	aiSvc          *Service
	extSvc         *externalexecservice.Service
	extStore       *externalexecservice.Store
	reg            *externalexec.Registry
	comfyServer    *comfyui.ServerAdapter
}

func newE2EStack(t *testing.T, v2RootCAs *x509.CertPool) *e2eStack {
	t.Helper()
	dir := t.TempDir()
	localStatePath := filepath.Join(dir, "runtime", "local-state.json")
	aiSvc, err := New(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, config.Config{LocalStatePath: localStatePath})
	if err != nil {
		t.Fatalf("ai.New: %v", err)
	}
	aiSvc.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())

	reg := externalexec.NewRegistry()
	ollamaAdapter := ollama.NewAdapter()

	comfySrv := comfyui.NewServerAdapterWithOptions(comfyui.ServerOptions{
		HistoryPollInterval: 15 * time.Millisecond,
		WSFallbackPoll:      25 * time.Millisecond,
	})
	t.Cleanup(func() { comfySrv.Close() })

	v2Opts := comfyui.V2Options{
		PollInterval: 15 * time.Millisecond,
	}
	if v2RootCAs != nil {
		v2Opts.ClientOptions = externalexec.ClientOptions{RootCAs: v2RootCAs}
	}
	comfyV2 := comfyui.NewV2AdapterWithOptions(v2Opts)
	if err := errors.Join(
		reg.RegisterInspector(ollamaAdapter),
		reg.RegisterTextEmbed(ollamaAdapter.Kind(), ollamaAdapter),
		reg.RegisterInspector(comfySrv),
		reg.RegisterMediaJob(comfySrv.Kind(), comfySrv),
		reg.RegisterInspector(comfyV2),
		reg.RegisterMediaJob(comfyV2.Kind(), comfyV2),
	); err != nil {
		t.Fatal(err)
	}

	extStore := externalexecservice.NewStoreWithMemorySecrets(filepath.Join(dir, "protected-state"))
	if err := extStore.ReconcileStartup(); err != nil {
		t.Fatalf("extStore.ReconcileStartup: %v", err)
	}
	extSvc := externalexecservice.New(slog.New(slog.NewTextHandler(io.Discard, nil)), extStore, reg, auditlog.New(256))
	aiSvc.SetExternalExecutorRegistry(reg)
	aiSvc.SetExternalExecutorService(extSvc)

	return &e2eStack{
		dir:            dir,
		localStatePath: localStatePath,
		aiSvc:          aiSvc,
		extSvc:         extSvc,
		extStore:       extStore,
		reg:            reg,
		comfyServer:    comfySrv,
	}
}

func e2eSaveBasicComfyTarget(t *testing.T, extSvc *externalexecservice.Service, desktopCtx context.Context, execID string) string {
	t.Helper()
	resp, err := extSvc.SaveExternalTarget(desktopCtx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         execID,
		DisplayName:        "E2E Txt2Img",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec: &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{
			ComfyWorkflow: &runtimev1.ExternalComfyWorkflowTemplate{
				ApiPromptJson: `{
				"3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 6, "positive": ["6", 0]}},
				"5": {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 512, "batch_size": 1}},
				"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default"}},
				"9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}},
				"99": {"class_type": "SideBranchNode", "inputs": {"text": "unbound"}}
			}`,
				InputBindings: []*runtimev1.ExternalComfyInputBinding{
					{LogicalField: "prompt", NodeId: "6", InputKey: "text", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING, Required: true},
					{LogicalField: "width", NodeId: "5", InputKey: "width", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64},
					{LogicalField: "height", NodeId: "5", InputKey: "height", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64},
					{LogicalField: "seed", NodeId: "3", InputKey: "seed", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64, RandomizeWhenOmitted: true},
				},
				OutputBindings: []*runtimev1.ExternalComfyOutputBinding{
					{OutputSlot: "primary_image", NodeId: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget(basic): %v", err)
	}
	return resp.GetTarget().GetTargetId()
}

func e2eSaveI2IComfyTarget(t *testing.T, extSvc *externalexecservice.Service, desktopCtx context.Context, execID string) string {
	t.Helper()
	resp, err := extSvc.SaveExternalTarget(desktopCtx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         execID,
		DisplayName:        "E2E Img2Img",
		CapabilityContract: aicapabilities.ImageGenerate,
		SupportedFeatures:  []string{aicapabilities.FeatureInputImage},
		Spec: &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{
			ComfyWorkflow: &runtimev1.ExternalComfyWorkflowTemplate{
				ApiPromptJson: `{
				"3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 6, "positive": ["6", 0], "latent_image": ["10", 0]}},
				"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default"}},
				"10": {"class_type": "LoadImage", "inputs": {"image": "placeholder.png"}},
				"9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
			}`,
				InputBindings: []*runtimev1.ExternalComfyInputBinding{
					{LogicalField: "prompt", NodeId: "6", InputKey: "text", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING, Required: true},
					{LogicalField: "seed", NodeId: "3", InputKey: "seed", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64, RandomizeWhenOmitted: true},
					{LogicalField: "reference.image.0", NodeId: "10", InputKey: "image", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF, Required: true},
				},
				OutputBindings: []*runtimev1.ExternalComfyOutputBinding{
					{OutputSlot: "primary_image", NodeId: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget(i2i): %v", err)
	}
	return resp.GetTarget().GetTargetId()
}

func TestExternalE2E_V01_V02_ConfigIsolationFreezeRevocationAndRedaction(t *testing.T) {
	const bearerToken = "e2e-comfy-secret-token-7788"

	var (
		mu              sync.Mutex
		server1Hits     atomic.Int32
		server2Hits     atomic.Int32
		viewHits        atomic.Int32
		historyGate     = make(chan struct{})
		pendingHistory  atomic.Bool
		historyHits     atomic.Int32
		pendingPolls    atomic.Int32
		historyEntered  = make(chan struct{}, 1)
		promptReceived  = make(chan struct{}, 4)
		forcePromptFail atomic.Bool
		lastPromptBody  string
	)
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	comfySrv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		server1Hits.Add(1)
		if r.Header.Get("Authorization") != "Bearer "+bearerToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.URL.Path == "/system_stats":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"system":{"comfyui_version":"0.46.0","os":"nt"}}`))
		case r.URL.Path == "/object_info":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(e2eDefaultComfyObjectInfo()))
		case r.URL.Path == "/ws":
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer func() { _ = conn.Close() }()
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		case r.Method == http.MethodPost && r.URL.Path == "/prompt":
			if forcePromptFail.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte("internal crash at " + r.Host + " Bearer " + bearerToken))
				return
			}
			raw, _ := io.ReadAll(r.Body)
			mu.Lock()
			lastPromptBody = string(raw)
			mu.Unlock()
			select {
			case promptReceived <- struct{}{}:
			default:
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"prompt_id":"e2e-freeze-p1","number":1,"node_errors":{}}`))
		case strings.HasPrefix(r.URL.Path, "/history/"):
			historyHits.Add(1)
			mu.Lock()
			gate := historyGate
			mu.Unlock()
			waiting := pendingHistory.Load()
			if waiting {
				pendingPolls.Add(1)
			}
			select {
			case historyEntered <- struct{}{}:
			default:
			}
			select {
			case <-gate:
			case <-r.Context().Done():
				return
			}
			if waiting {
				_, _ = fmt.Fprint(w, "{}")
				return
			}
			pid := strings.TrimPrefix(r.URL.Path, "/history/")
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{"9":{"images":[{"filename":"e2e.png","subfolder":"","type":"output"}]}}}}`, pid)
		case r.URL.Path == "/view":
			viewHits.Add(1)
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(e2ePNGBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer comfySrv1.Close()

	comfySrv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		server2Hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer comfySrv2.Close()

	stack := newE2EStack(t, nil)
	desktopCtx := e2eDesktopPrincipalContext("acct-e2e")
	writeCfgCtx := protectedAppAIConfigPrincipalContext("acct-e2e", "app.e2e")
	readCfgCtx := localAppAIConfigContext("acct-e2e", "app.e2e", accountservice.LocalAppOperationAppAIConfigRead)
	optCfgCtx := localAppAIConfigContext("acct-e2e", "app.e2e", accountservice.LocalAppOperationAppAIConfigOptionsList)
	ownerCtx := scenarioJobUserContext("app.e2e", "acct-e2e")

	// Register ComfyUI executor via real RuntimeExternalExecutorService gRPC handler.
	createdExec, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "E2E ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     comfySrv1.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: bearerToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := createdExec.GetExecutor().GetExecutorId()

	// Real TestExternalExecutor probe.
	testResp, err := stack.extSvc.TestExternalExecutor(desktopCtx, &runtimev1.TestExternalExecutorRequest{ExecutorId: execID})
	if err != nil || !testResp.GetHealth().GetOk() || testResp.GetHealth().GetServerVersion() != "0.46.0" {
		t.Fatalf("TestExternalExecutor = %+v, err=%v", testResp, err)
	}
	basicTargetID := e2eSaveBasicComfyTarget(t, stack.extSvc, desktopCtx, execID)
	i2iTargetID := e2eSaveI2IComfyTarget(t, stack.extSvc, desktopCtx, execID)

	// V01: 3-state AIConfig round-trip + options + blocked projection + zero leakage.
	execOpts, err := stack.aiSvc.ListAppAIConfigOptions(optCfgCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_ExternalExecutors{
			ExternalExecutors: &runtimev1.AIConfigExternalExecutorOptionsQuery{CapabilityContract: aicapabilities.ImageGenerate},
		},
	})
	if err != nil || len(execOpts.GetExternalExecutors().GetOptions()) != 1 {
		t.Fatalf("ListAppAIConfigOptions(ExternalExecutors) = %+v, %v", execOpts, err)
	}
	targetOpts, err := stack.aiSvc.ListAppAIConfigOptions(optCfgCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_ExternalTargets{
			ExternalTargets: &runtimev1.AIConfigExternalTargetOptionsQuery{
				CapabilityContract: aicapabilities.ImageGenerate,
				ExecutorRef:        execID,
			},
		},
	})
	if err != nil || len(targetOpts.GetExternalTargets().GetOptions()) != 2 {
		t.Fatalf("ListAppAIConfigOptions(ExternalTargets) = %+v, %v", targetOpts, err)
	}
	rawOpts, _ := protojson.Marshal(targetOpts)
	if strings.Contains(string(rawOpts), "127.0.0.1") || strings.Contains(string(rawOpts), bearerToken) || strings.Contains(string(rawOpts), "KSampler") {
		t.Fatalf("target options leaked origin/token/workflow: %s", string(rawOpts))
	}

	// Save External -> Local -> External round-trip.
	extCfg := appAIConfig("app.e2e", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.ImageGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_External{
			External: &runtimev1.AIConfigExternalIntent{ExecutorRef: execID, TargetRef: basicTargetID},
		},
	})
	write1, err := stack.aiSvc.OverwriteAppAIConfig(writeCfgCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: extCfg, ExpectedRevision: "0"})
	if err != nil || !write1.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig(external): %+v, %v", write1, err)
	}
	write2, err := stack.aiSvc.OverwriteAppAIConfig(writeCfgCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig("app.e2e", localAppAIConfigIntent(aicapabilities.ImageGenerate)), ExpectedRevision: write1.GetRevision()})
	if err != nil || !write2.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig(local): %+v, %v", write2, err)
	}
	write3, err := stack.aiSvc.OverwriteAppAIConfig(writeCfgCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: extCfg, ExpectedRevision: write2.GetRevision()})
	if err != nil || !write3.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig(external again): %+v, %v", write3, err)
	}
	gotCfg, err := stack.aiSvc.GetAppAIConfig(readCfgCtx, &runtimev1.GetAppAIConfigRequest{})
	if err != nil || len(gotCfg.GetEffectiveSelections()) != 1 || gotCfg.GetEffectiveSelections()[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		t.Fatalf("GetAppAIConfig = %+v, err=%v", gotCfg, err)
	}

	// V02: Reject App-injected URL, raw workflow extension, and cross-owner artifact BEFORE hitting server.
	hitsBefore := server1Hits.Load()
	_, err = stack.aiSvc.SubmitScenarioJob(ownerCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "bad", Inputs: []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "http://169.254.169.254/latest")}},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("expected AI_INPUT_INVALID for ReferenceImages URL, got %v", err)
	}
	_, err = stack.aiSvc.SubmitScenarioJob(ownerCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "portrait", Background: "opaque"},
		}},
	})
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("unsupported ComfyUI background: %v", err)
	}
	wfPayload, _ := structpb.NewStruct(map[string]any{"workflow": `{"1":{}}`})
	_, err = stack.aiSvc.SubmitScenarioJob(ownerCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "bad ext"},
		}},
		Extensions: []*runtimev1.ScenarioExtension{{Namespace: "nimi.scenario.image.request", Payload: wfPayload}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("expected AI_INPUT_INVALID for workflow injection extension, got %v", err)
	}
	_ = stack.aiSvc.runtimeArtifacts.Put("art-other-acct", runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    e2ePNGBytes,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.e2e", SubjectUserID: "acct-other"},
	})
	i2iCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   i2iTargetID,
	})
	_, err = stack.aiSvc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "steal", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-other-acct")}},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN {
		t.Fatalf("expected ARTIFACT_FORBIDDEN for cross-owner artifact, got %v", err)
	}
	if server1Hits.Load() != hitsBefore {
		t.Fatal("rejected inputs must not touch external server")
	}

	// V02: In-flight freeze across AIConfig, target template, and base_url edits!
	seedVal := int64(12345)
	subFreeze, err := stack.aiSvc.SubmitScenarioJob(ownerCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "freeze test", Seed: &seedVal},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(freeze): %v", err)
	}
	select {
	case <-promptReceived:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for POST /prompt")
	}
	select {
	case <-historyEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("first external poll did not arrive")
	}
	// The accepted /history may finish. Neither endpoint may receive /view.
	if _, err := stack.extSvc.UpdateExternalExecutor(desktopCtx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		BaseUrl:    proto.String(comfySrv2.URL),
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"base_url"}},
	}); err != nil {
		t.Fatalf("UpdateExternalExecutor base_url: %v", err)
	}
	if _, err := stack.aiSvc.OverwriteAppAIConfig(writeCfgCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config:           appAIConfig("app.e2e", localAppAIConfigIntent(aicapabilities.ImageGenerate)),
		ExpectedRevision: write3.GetRevision(),
	}); err != nil {
		t.Fatalf("OverwriteAppAIConfig(switch to local mid-flight): %v", err)
	}
	close(historyGate)
	waitForExternalObservationIssue(t, stack.aiSvc, ownerCtx, subFreeze.GetJob().GetJobId(), "e2e-freeze-p1", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	if server2Hits.Load() != 0 || viewHits.Load() != 0 || historyHits.Load() != 1 {
		t.Fatalf("unexpected requests after mutation: replacement=%d downloads=%d polls=%d", server2Hits.Load(), viewHits.Load(), historyHits.Load())
	}
	mu.Lock()
	frozenBody := lastPromptBody
	mu.Unlock()
	if !strings.Contains(frozenBody, `"freeze test"`) || !strings.Contains(frozenBody, `"seed":12345`) {
		t.Fatalf("unexpected frozen prompt body: %s", frozenBody)
	}

	// Restore base_url to comfySrv1 for disable-mid-flight & error-redaction checks.
	if _, err := stack.extSvc.UpdateExternalExecutor(desktopCtx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		BaseUrl:    proto.String(comfySrv1.URL),
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"base_url"}},
	}); err != nil {
		t.Fatalf("restore base_url: %v", err)
	}
	mu.Lock()
	historyGate = make(chan struct{})
	mu.Unlock()
	pendingHistory.Store(true)
	viewHitsBefore := viewHits.Load()
	basicCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   basicTargetID,
	})
	subDisable, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "disable mid-flight"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(disable): %v", err)
	}
	select {
	case <-promptReceived:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for POST /prompt (disable test)")
	}
	select {
	case <-historyEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("first external poll did not arrive")
	}
	if _, err := stack.extSvc.UpdateExternalExecutor(desktopCtx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		Status:     runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED,
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"status"}},
	}); err != nil {
		t.Fatalf("disable executor: %v", err)
	}
	close(historyGate)
	waitForExternalObservationIssue(t, stack.aiSvc, ownerCtx, subDisable.GetJob().GetJobId(), "e2e-freeze-p1", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	if viewHits.Load() != viewHitsBefore {
		t.Fatalf("disabled executor allowed %d downloads", viewHits.Load()-viewHitsBefore)
	}
	if polls := pendingPolls.Load(); polls != 1 {
		t.Fatalf("executor was polled after disable: %d", polls)
	}
	// Re-enable and verify error redaction when server returns 500 leaking host + bearer token.
	if _, err := stack.extSvc.UpdateExternalExecutor(desktopCtx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		Status:     runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_ACTIVE,
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"status"}},
	}); err != nil {
		t.Fatalf("re-enable executor: %v", err)
	}
	forcePromptFail.Store(true)
	subErr, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.e2e", SubjectUserId: "acct-e2e"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "redact err"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(redact): %v", err)
	}
	// On HTTP 500 after OnDispatchPossible, job enters RUNNING + UNKNOWN + observation_issue (zero leakage).
	time.Sleep(100 * time.Millisecond)
	gotErrJob, err := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subErr.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(redact): %v", err)
	}
	rawErrJob, _ := protojson.Marshal(gotErrJob)
	if strings.Contains(string(rawErrJob), "127.0.0.1") || strings.Contains(string(rawErrJob), bearerToken) {
		t.Fatalf("job response leaked origin or bearer token: %s", string(rawErrJob))
	}
}

func TestExternalE2E_V03_ComfyUIServerSeedsPreflightNodeErrorsWSAndCancel(t *testing.T) {
	var (
		mu             sync.Mutex
		wsClientIDs    []string
		promptSeq      atomic.Int32
		promptBodies   []string
		promptClientID string
		cancelCalls    atomic.Int32
		interruptCalls atomic.Int32
		queueCalls     atomic.Int32
		nodeErrorsMode string // "", "side", "required"
		cancelStatus   = http.StatusOK
		holdHistory    chan struct{}
	)
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/object_info":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(e2eDefaultComfyObjectInfo()))
		case r.URL.Path == "/ws":
			cid := r.URL.Query().Get("clientId")
			mu.Lock()
			wsClientIDs = append(wsClientIDs, cid)
			mu.Unlock()
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer func() { _ = conn.Close() }()
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		case r.Method == http.MethodPost && r.URL.Path == "/prompt":
			raw, _ := io.ReadAll(r.Body)
			var reqObj map[string]any
			_ = json.Unmarshal(raw, &reqObj)
			cid, _ := reqObj["client_id"].(string)
			n := promptSeq.Add(1)
			pid := fmt.Sprintf("v03-prompt-%d", n)
			mu.Lock()
			promptBodies = append(promptBodies, string(raw))
			promptClientID = cid
			mode := nodeErrorsMode
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			switch mode {
			case "side":
				_, _ = fmt.Fprintf(w, `{"prompt_id":"%s","number":%d,"node_errors":{"99":{"errors":[{"message":"optional side error"}]}}}`, pid, n)
			case "required":
				_, _ = fmt.Fprintf(w, `{"prompt_id":"%s","number":%d,"node_errors":{"6":{"errors":[{"message":"clip failed"}]}}}`, pid, n)
			default:
				_, _ = fmt.Fprintf(w, `{"prompt_id":"%s","number":%d,"node_errors":{}}`, pid, n)
			}
		case strings.HasPrefix(r.URL.Path, "/history/"):
			mu.Lock()
			gate := holdHistory
			mu.Unlock()
			if gate != nil {
				select {
				case <-gate:
				case <-r.Context().Done():
					return
				}
			}
			pid := strings.TrimPrefix(r.URL.Path, "/history/")
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{"9":{"images":[{"filename":"v03.png","subfolder":"","type":"output"}]}}}}`, pid)
		case r.URL.Path == "/view":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(e2ePNGBytes)
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/jobs/") && strings.HasSuffix(r.URL.Path, "/cancel"):
			cancelCalls.Add(1)
			mu.Lock()
			st := cancelStatus
			mu.Unlock()
			if st == http.StatusNotFound {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"cancelled":true}`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/jobs/"):
			_, _ = fmt.Fprintf(w, `{"id":%q,"status":"cancelled"}`, strings.TrimPrefix(r.URL.Path, "/api/jobs/"))
		case r.URL.Path == "/interrupt":
			interruptCalls.Add(1)
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/queue":
			queueCalls.Add(1)
			w.WriteHeader(http.StatusOK)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stack := newE2EStack(t, nil)
	desktopCtx := e2eDesktopPrincipalContext("acct-v03")
	ownerCtx := scenarioJobUserContext("app.v03", "acct-v03")

	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "V03 ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     srv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()
	basicTargetID := e2eSaveBasicComfyTarget(t, stack.extSvc, desktopCtx, execID)
	basicCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   basicTargetID,
	})

	// 1. seed=0, 64-bit seed=9007199254740993, random seed + WS clientId matched before POST /prompt.
	seedZero := int64(0)
	seed64 := int64(9007199254740993)
	for _, tc := range []struct {
		name string
		seed *int64
		want string
	}{
		{"seed_zero", &seedZero, `"seed":0`},
		{"seed_64bit", &seed64, `"seed":9007199254740993`},
		{"seed_random", nil, `"seed":`},
	} {
		sub, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v03", SubjectUserId: "acct-v03"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: tc.name, Seed: tc.seed},
			}},
		})
		if err != nil {
			t.Fatalf("%s SubmitScenarioJob: %v", tc.name, err)
		}
		done := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, sub.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
		if len(done.GetJob().GetArtifacts()) != 1 {
			t.Fatalf("%s expected 1 artifact", tc.name)
		}
		mu.Lock()
		lastBody := promptBodies[len(promptBodies)-1]
		cid := promptClientID
		wsSeen := append([]string(nil), wsClientIDs...)
		mu.Unlock()
		if !strings.Contains(lastBody, tc.want) {
			t.Fatalf("%s prompt JSON missing %s: %s", tc.name, tc.want, lastBody)
		}
		foundWS := false
		for _, wcid := range wsSeen {
			if wcid == cid && cid != "" {
				foundWS = true
				break
			}
		}
		if !foundWS {
			t.Fatalf("%s WS clientId %q was not connected before /prompt (seen=%v)", tc.name, cid, wsSeen)
		}
	}

	// 2. /object_info missing custom node preflight fails BEFORE POST /prompt.
	missingTargetResp, err := stack.extSvc.SaveExternalTarget(desktopCtx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         execID,
		DisplayName:        "Missing Custom Node",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec: &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{
			ComfyWorkflow: &runtimev1.ExternalComfyWorkflowTemplate{
				ApiPromptJson: `{
				"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "hi"}},
				"77": {"class_type": "MissingCustomNodeXYZ", "inputs": {"in": ["6", 0]}},
				"9": {"class_type": "SaveImage", "inputs": {"images": ["77", 0]}}
			}`,
				InputBindings: []*runtimev1.ExternalComfyInputBinding{
					{LogicalField: "prompt", NodeId: "6", InputKey: "text", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING, Required: true},
				},
				OutputBindings: []*runtimev1.ExternalComfyOutputBinding{
					{OutputSlot: "primary_image", NodeId: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget(missing node): %v", err)
	}
	promptsBefore := promptSeq.Load()
	missingCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   missingTargetResp.GetTarget().GetTargetId(),
	})
	subMissing, err := stack.aiSvc.SubmitScenarioJob(missingCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v03", SubjectUserId: "acct-v03"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "missing node"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(missing node): %v", err)
	}
	missingDone := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, subMissing.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
	if promptSeq.Load() != promptsBefore {
		t.Fatalf("missing custom node preflight still sent POST /prompt!")
	}
	if missingDone.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
		t.Fatalf("missing node submission_outcome = %v, want NOT_DISPATCHED", missingDone.GetJob().GetSubmissionOutcome())
	}
	if missingDone.GetJob().GetReasonCode() != runtimev1.ReasonCode_AI_MODEL_NOT_READY {
		t.Fatalf("missing node reason_code = %v, want AI_MODEL_NOT_READY", missingDone.GetJob().GetReasonCode())
	}
	if detail := missingDone.GetJob().GetReasonDetail(); !strings.Contains(detail, "MissingCustomNodeXYZ") ||
		strings.Contains(detail, "127.0.0.1") || strings.Contains(detail, "http://") {
		t.Fatalf("missing node reason_detail must preserve exact missing node class name without leaking origin: got %q", detail)
	}
	// Crafted MissingNodeClassesError containing origin or bearer token must still be scrubbed.
	leakedMissing := grpcerr.WrapWithReasonCode(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_MODEL_NOT_READY,
		&comfyui.MissingNodeClassesError{Missing: []string{"http://127.0.0.1:8188/bad", "secret-tok-v03"}},
		grpcerr.ReasonOptions{},
	)
	scrubbed := sanitizeExternalExecError(leakedMissing, externalexec.ResolvedEndpoint{
		BaseURL:     "http://127.0.0.1:8188",
		BearerToken: "secret-tok-v03",
	})
	if strings.Contains(scrubbed.Error(), "127.0.0.1") || strings.Contains(scrubbed.Error(), "secret-tok-v03") ||
		!strings.Contains(scrubbed.Error(), "external target is not ready") {
		t.Fatalf("expected secret-bearing missing-node detail to be scrubbed, got %q", scrubbed.Error())
	}

	// 3. node_errors: non-required side branch -> succeeds; required branch -> persists prompt_id FIRST, cancels via /api/jobs/{id}/cancel, fails.
	mu.Lock()
	nodeErrorsMode = "side"
	mu.Unlock()
	subSide, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v03", SubjectUserId: "acct-v03"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "side node_error ok"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(side node_errors): %v", err)
	}
	waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, subSide.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)

	cancelsBeforeReq := cancelCalls.Load()
	mu.Lock()
	nodeErrorsMode = "required"
	mu.Unlock()
	subReqErr, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v03", SubjectUserId: "acct-v03"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "required node_error fails"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(required node_errors): %v", err)
	}
	reqErrDone := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, subReqErr.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
	if !strings.HasPrefix(reqErrDone.GetJob().GetProviderJobId(), "v03-prompt-") ||
		reqErrDone.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
		t.Fatalf("required node_errors did not persist prompt_id first: id=%q outcome=%v", reqErrDone.GetJob().GetProviderJobId(), reqErrDone.GetJob().GetSubmissionOutcome())
	}
	if cancelCalls.Load() <= cancelsBeforeReq {
		t.Fatal("required node_errors did not call targeted /api/jobs/{id}/cancel")
	}

	// 4. Atomic targeted cancel: 200 -> CONFIRMED; 404 old ComfyUI -> UNCONFIRMED; ZERO /interrupt or /queue calls.
	mu.Lock()
	nodeErrorsMode = ""
	holdHistory = make(chan struct{})
	cancelStatus = http.StatusOK
	mu.Unlock()
	subCancelOK, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v03", SubjectUserId: "acct-v03"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cancel confirmed"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(cancel 200): %v", err)
	}
	// Wait until ProviderJobId is persisted.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		g, _ := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subCancelOK.GetJob().GetJobId()})
		if g.GetJob().GetProviderJobId() != "" {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	cancelOKResp, err := stack.aiSvc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: subCancelOK.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("CancelScenarioJob(200): %v", err)
	}
	if cancelOKResp.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED {
		t.Fatalf("cancel 200 StopOutcome = %v, want CONFIRMED", cancelOKResp.GetJob().GetStopOutcome())
	}

	mu.Lock()
	cancelStatus = http.StatusNotFound
	mu.Unlock()
	subCancel404, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v03", SubjectUserId: "acct-v03"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cancel 404 old comfy"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(cancel 404): %v", err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		g, _ := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subCancel404.GetJob().GetJobId()})
		if g.GetJob().GetProviderJobId() != "" {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	cancel404Resp, err := stack.aiSvc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: subCancel404.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("CancelScenarioJob(404): %v", err)
	}
	if cancel404Resp.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
		t.Fatalf("cancel 404 StopOutcome = %v, want UNCONFIRMED", cancel404Resp.GetJob().GetStopOutcome())
	}
	if interruptCalls.Load() != 0 || queueCalls.Load() != 0 {
		t.Fatalf("forbidden global /interrupt (%d) or /queue (%d) was called!", interruptCalls.Load(), queueCalls.Load())
	}
	mu.Lock()
	close(holdHistory)
	mu.Unlock()
}

func TestExternalE2E_V04_ComfyUIServerInputImageEmptyOutputAndWSFallback(t *testing.T) {
	var (
		mu              sync.Mutex
		gotSubfolder    string
		gotUploadedData []byte
		gotPromptRaw    string
		emptyOutputMode atomic.Bool
		wsDropOnce      atomic.Bool
	)
	wsDropOnce.Store(true)
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/object_info":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(e2eDefaultComfyObjectInfo()))
		case r.URL.Path == "/ws":
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			// Simulate abrupt WS drop mid-run so adapter MUST fall back to /history/{prompt_id}!
			if wsDropOnce.Swap(false) {
				_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"progress","data":{"value":1,"max":4}}`))
				_ = conn.Close()
				return
			}
			defer func() { _ = conn.Close() }()
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		case r.Method == http.MethodPost && r.URL.Path == "/upload/image":
			if err := r.ParseMultipartForm(10 << 20); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			subf := r.FormValue("subfolder")
			file, _, err := r.FormFile("image")
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			data, _ := io.ReadAll(file)
			_ = file.Close()
			mu.Lock()
			gotSubfolder = subf
			gotUploadedData = data
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"name":"uploaded_ref.png","subfolder":"%s","type":"input"}`, subf)
		case r.Method == http.MethodPost && r.URL.Path == "/prompt":
			raw, _ := io.ReadAll(r.Body)
			mu.Lock()
			gotPromptRaw = string(raw)
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"prompt_id":"v04-p1","number":1,"node_errors":{}}`))
		case strings.HasPrefix(r.URL.Path, "/history/"):
			pid := strings.TrimPrefix(r.URL.Path, "/history/")
			w.Header().Set("Content-Type", "application/json")
			if emptyOutputMode.Load() {
				_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{}}}`, pid)
				return
			}
			_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{"9":{"images":[{"filename":"i2i_out.png","subfolder":"","type":"output"}]}}}}`, pid)
		case r.URL.Path == "/view":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(e2ePNGBytes2)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stack := newE2EStack(t, nil)
	desktopCtx := e2eDesktopPrincipalContext("acct-v04")
	ownerCtx := scenarioJobUserContext("app.v04", "acct-v04")
	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "V04 ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     srv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()
	basicTargetID := e2eSaveBasicComfyTarget(t, stack.extSvc, desktopCtx, execID)
	i2iTargetID := e2eSaveI2IComfyTarget(t, stack.extSvc, desktopCtx, execID)

	refArtID := "art-v04-ref"
	_ = stack.aiSvc.runtimeArtifacts.Put(refArtID, runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    e2ePNGBytes,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.v04", SubjectUserID: "acct-v04"},
	})

	// 1. Pre-dispatch rejection when target lacks input.image.
	basicCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   basicTargetID,
	})
	_, err = stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v04", SubjectUserId: "acct-v04"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "reject i2i", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, refArtID)}},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("expected AI_MEDIA_OPTION_UNSUPPORTED on txt2img target, got %v", err)
	}

	// 2. I2I upload under subfolder=nimi/<job_id>, LoadImage injection, WS disconnect -> /history fallback -> RuntimeArtifact!
	i2iCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   i2iTargetID,
	})
	subI2I, err := stack.aiSvc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v04", SubjectUserId: "acct-v04"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "stylize", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, refArtID)}},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(i2i): %v", err)
	}
	jobID := subI2I.GetJob().GetJobId()
	done := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	wantSubfolder := "nimi/" + jobID
	mu.Lock()
	subf := gotSubfolder
	upBytes := gotUploadedData
	promptRaw := gotPromptRaw
	mu.Unlock()
	if subf != wantSubfolder {
		t.Fatalf("upload subfolder = %q, want %q", subf, wantSubfolder)
	}
	if !bytes.Equal(upBytes, e2ePNGBytes) {
		t.Fatal("uploaded bytes did not match owned input artifact")
	}
	if !strings.Contains(promptRaw, wantSubfolder+"/uploaded_ref.png") {
		t.Fatalf("LoadImage input did not receive server-returned subfolder/name: %s", promptRaw)
	}
	outArtID := done.GetJob().GetArtifacts()[0].GetArtifactId()
	artRec, found := stack.aiSvc.runtimeArtifacts.Get(outArtID)
	if !found || !bytes.Equal(artRec.Bytes, e2ePNGBytes2) {
		t.Fatalf("RuntimeArtifact output mismatch: found=%v len=%d", found, len(artRec.Bytes))
	}

	// 3. Empty output history fails cleanly (NEVER COMPLETED).
	emptyOutputMode.Store(true)
	subEmpty, err := stack.aiSvc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v04", SubjectUserId: "acct-v04"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "empty outputs", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, refArtID)}},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(empty output): %v", err)
	}
	emptyDone := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, subEmpty.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
	if len(emptyDone.GetJob().GetArtifacts()) != 0 {
		t.Fatalf("empty output job published artifacts: %+v", emptyDone.GetJob().GetArtifacts())
	}
}

func TestExternalE2E_V05_V06_OllamaRealAdapterSyncStreamEmbedAndDigestSpaceID(t *testing.T) {
	var (
		mu              sync.Mutex
		embedDigest     = "sha256:embed-digest-aaa"
		breakNextStream atomic.Bool
		lastEmbedReq    map[string]any
		lastChatReq     map[string]any
		showCalls       atomic.Int32
		rejectOverLen   atomic.Bool
	)

	ollamaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/version":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"version":"0.40.19"}`))
		case "/api/tags":
			mu.Lock()
			d := embedDigest
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"models":[
				{"name":"custom-chat:latest","model":"custom-chat:latest","digest":"sha256:chat-digest-1","size":1000000},
				{"name":"plain-chat:latest","model":"plain-chat:latest","digest":"sha256:plain-digest-1","size":800000},
				{"name":"nomic-embed-text:latest","model":"nomic-embed-text:latest","digest":"%s","size":500000}
			]}`, d)
		case "/api/show":
			showCalls.Add(1)
			var body struct {
				Model string `json:"model"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "application/json")
			switch body.Model {
			case "custom-chat:latest":
				_, _ = w.Write([]byte(`{
					"capabilities":["completion","tools","vision","thinking"],
					"model_info":{"llama.context_length":8192}
				}`))
				return
			case "plain-chat:latest":
				_, _ = w.Write([]byte(`{
					"capabilities":["completion"],
					"model_info":{"llama.context_length":4096}
				}`))
				return
			}
			_, _ = w.Write([]byte(`{
				"capabilities":["embedding"],
				"model_info":{"nomic-bert.embedding_length":4}
			}`))
		case "/api/chat":
			rawBody, _ := io.ReadAll(r.Body)
			var payload map[string]any
			_ = json.Unmarshal(rawBody, &payload)
			mu.Lock()
			lastChatReq = payload
			mu.Unlock()

			stream, _ := payload["stream"].(bool)
			msgs, _ := payload["messages"].([]any)
			_, hasTools := payload["tools"]
			hasToolResult := false
			hasVisionImage := false
			for _, rawMsg := range msgs {
				m, _ := rawMsg.(map[string]any)
				if m["role"] == "tool" {
					hasToolResult = true
				}
				if imgs, ok := m["images"].([]any); ok && len(imgs) > 0 {
					hasVisionImage = true
				}
			}
			if !stream {
				w.Header().Set("Content-Type", "application/json")
				if hasVisionImage {
					_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"vision ok"},"done":true,"done_reason":"stop","prompt_eval_count":12,"eval_count":3}`))
					return
				}
				if hasTools && !hasToolResult {
					_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup","arguments":{"city":"Tokyo"}}}]},"done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":4}`))
					return
				}
				if hasToolResult {
					_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"tool roundtrip ok"},"done":true,"done_reason":"stop","prompt_eval_count":14,"eval_count":4}`))
					return
				}
				_, _ = fmt.Fprintf(w, `{"model":"custom-chat:latest","message":{"role":"assistant","content":"sync turns=%d"},"done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":5}`, len(msgs))
				return
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			flusher, _ := w.(http.Flusher)
			if hasTools {
				_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"calling "},"done":false}` + "\n"))
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup","arguments":{"city":"Kyoto"}}}]},"done":false}` + "\n"))
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":9,"eval_count":5}` + "\n"))
				return
			}
			_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"hello "},"done":false}` + "\n"))
			if flusher != nil {
				flusher.Flush()
			}
			if breakNextStream.Swap(false) {
				// Abrupt EOF without done:true!
				return
			}
			_, _ = w.Write([]byte(`{"model":"custom-chat:latest","message":{"role":"assistant","content":"ollama"},"done":true,"done_reason":"stop","prompt_eval_count":7,"eval_count":3}` + "\n"))
		case "/api/embed":
			raw, _ := io.ReadAll(r.Body)
			var payload map[string]any
			_ = json.Unmarshal(raw, &payload)
			mu.Lock()
			lastEmbedReq = payload
			mu.Unlock()
			if rejectOverLen.Load() {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"input length exceeds context length"}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"nomic-embed-text:latest","embeddings":[[0.1,0.2,0.3,0.4],[0.5,0.6,0.7,0.8]],"prompt_eval_count":12}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ollamaSrv.Close()

	stack := newE2EStack(t, nil)
	desktopCtx := e2eDesktopPrincipalContext("acct-ollama")
	ownerCtx := scenarioJobUserContext("app.ollama", "acct-ollama")
	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "E2E Ollama",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     ollamaSrv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(ollama): %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()

	// V05.1: DiscoverExternalTargets strict capability intersection (vision -> input.image, thinking NOT exposed).
	discResp, err := stack.extSvc.DiscoverExternalTargets(desktopCtx, &runtimev1.DiscoverExternalTargetsRequest{ExecutorId: execID})
	if err != nil {
		t.Fatalf("DiscoverExternalTargets: %v", err)
	}
	var chatTarget *runtimev1.ExternalTarget
	var plainTarget *runtimev1.ExternalTarget
	for _, tgt := range discResp.GetTargets() {
		switch tgt.GetTargetId() {
		case "custom-chat:latest":
			chatTarget = tgt
		case "plain-chat:latest":
			plainTarget = tgt
		}
	}
	if chatTarget == nil || chatTarget.GetCapabilityContract() != aicapabilities.TextGenerate {
		t.Fatalf("expected custom-chat:latest text.generate target, got %+v", discResp.GetTargets())
	}
	if plainTarget == nil || plainTarget.GetCapabilityContract() != aicapabilities.TextGenerate {
		t.Fatalf("expected plain-chat:latest text.generate target, got %+v", discResp.GetTargets())
	}
	if len(plainTarget.GetSupportedFeatures()) != 0 {
		t.Fatalf("non-vision plain-chat:latest must not expose input.image, got %v", plainTarget.GetSupportedFeatures())
	}
	sawInputImage := false
	for _, f := range chatTarget.GetSupportedFeatures() {
		if f == aicapabilities.FeatureInputImage {
			sawInputImage = true
		}
		if f == "tools" || f == "thinking" {
			t.Fatalf("raw Ollama capability %q leaked into SupportedFeatures", f)
		}
	}
	if !sawInputImage {
		t.Fatalf("vision model custom-chat:latest missing input.image in SupportedFeatures: %v", chatTarget.GetSupportedFeatures())
	}

	// Verify READY External text.generate AIConfigEffectiveSelection preserves target.ContextLength
	// and leaves Local-only ContextWindowTokens / Cloud-only RequestCapacityFloorTokens unset.
	writeOllamaCfgCtx := protectedAppAIConfigPrincipalContext("acct-ollama", "app.ollama")
	readOllamaCfgCtx := localAppAIConfigContext("acct-ollama", "app.ollama", accountservice.LocalAppOperationAppAIConfigRead)
	ollamaCfg := appAIConfig("app.ollama", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.TextGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_External{
			External: &runtimev1.AIConfigExternalIntent{ExecutorRef: execID, TargetRef: "custom-chat:latest"},
		},
	})
	if _, err := stack.aiSvc.OverwriteAppAIConfig(writeOllamaCfgCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: ollamaCfg, ExpectedRevision: "0"}); err != nil {
		t.Fatalf("OverwriteAppAIConfig(ollama text.generate): %v", err)
	}
	gotOllamaCfg, err := stack.aiSvc.GetAppAIConfig(readOllamaCfgCtx, &runtimev1.GetAppAIConfigRequest{})
	if err != nil || len(gotOllamaCfg.GetEffectiveSelections()) != 1 {
		t.Fatalf("GetAppAIConfig(ollama) = %+v, err=%v", gotOllamaCfg, err)
	}
	ollamaSel := gotOllamaCfg.GetEffectiveSelections()[0]
	if ollamaSel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || ollamaSel.GetExternal() == nil {
		t.Fatalf("expected READY external text.generate selection, got %+v", ollamaSel)
	}
	if ollamaSel.GetExternal().GetTarget().GetContextLength() == 0 {
		t.Fatalf("expected non-zero external target context_length, got %+v", ollamaSel.GetExternal().GetTarget())
	}

	// V05.2: Multi-turn sync text.generate.
	chatCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "custom-chat:latest",
	})
	syncResp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				SystemPrompt: "be concise",
				Input: []*runtimev1.ChatMessage{
					{Role: "user", Content: "turn 1"},
					{Role: "assistant", Content: "reply 1"},
					{Role: "user", Content: "turn 2"},
				},
			},
		}},
	})
	if err != nil {
		t.Fatalf("ExecuteScenario(ollama sync): %v", err)
	}
	if syncResp.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL ||
		syncResp.GetOutput().GetTextGenerate().GetText() != "sync turns=4" {
		t.Fatalf("unexpected sync response: route=%v text=%q", syncResp.GetRouteDecision(), syncResp.GetOutput().GetTextGenerate().GetText())
	}

	// V05.2b: Canonical multi-turn replay using assistant TurnItems (Lab / StreamLocalAppTextTurn shape).
	turnItemsInput := []*runtimev1.ChatMessage{
		{Role: "user", Content: "turn 1"},
		{
			Role: "assistant",
			TurnItems: []*runtimev1.TextTurnItem{
				{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "reply 1 part A "}},
				}}},
				{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "part B"}},
				}}},
			},
		},
		{Role: "user", Content: "turn 2"},
	}
	turnSyncResp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				SystemPrompt: "be concise",
				Input:        turnItemsInput,
			},
		}},
	})
	if err != nil {
		t.Fatalf("ExecuteScenario(ollama sync with TurnItems): %v", err)
	}
	if turnSyncResp.GetOutput().GetTextGenerate().GetText() != "sync turns=4" {
		t.Fatalf("unexpected TurnItems sync response: %q", turnSyncResp.GetOutput().GetTextGenerate().GetText())
	}
	turnStream := &recordingScenarioStream{ctx: chatCtx}
	if err := stack.aiSvc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{Input: turnItemsInput},
		}},
	}, turnStream); err != nil {
		t.Fatalf("StreamScenario(ollama TurnItems): %v", err)
	}
	if turnStream.events[len(turnStream.events)-1].GetEventType() != runtimev1.StreamEventType_STREAM_EVENT_COMPLETED {
		t.Fatalf("expected COMPLETED for TurnItems stream, got %+v", turnStream.events)
	}
	// Non-tools/non-thinking target (plain-chat:latest) MUST keep rejecting reasoning_summary,
	// tool_call, tool_result, tools, and vision inputs, while invalid TurnItems shapes on
	// custom-chat:latest (orphan tool_result, empty text item, mixed content + turn_items) fail closed.
	plainChatCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "plain-chat:latest",
	})
	for _, badCase := range []struct {
		name   string
		ctx    context.Context
		msg    *runtimev1.ChatMessage
		reason runtimev1.ReasonCode
	}{
		{
			name: "non_thinking_reasoning_summary",
			ctx:  plainChatCtx,
			msg: &runtimev1.ChatMessage{
				Role: "assistant",
				TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_ReasoningSummary{ReasoningSummary: &runtimev1.ReasoningSummary{Text: "hmm"}},
				}}}},
			},
			reason: runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED,
		},
		{
			name: "non_tools_tool_call",
			ctx:  plainChatCtx,
			msg: &runtimev1.ChatMessage{
				Role: "assistant",
				TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: &runtimev1.ToolCall{Id: "c1", Name: "lookup", ArgumentsJson: "{}"}},
				}}}},
			},
			reason: runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED,
		},
		{
			name: "non_tools_tool_result",
			ctx:  plainChatCtx,
			msg: &runtimev1.ChatMessage{
				Role:      "tool",
				TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{ToolCallId: "c1", ToolName: "lookup", Result: structpb.NewStringValue("ok")}}}},
			},
			reason: runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED,
		},
		{
			name: "orphan_tool_result",
			ctx:  chatCtx,
			msg: &runtimev1.ChatMessage{
				Role:      "tool",
				TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{ToolCallId: "c1", ToolName: "lookup", Result: structpb.NewStringValue("ok")}}}},
			},
			reason: runtimev1.ReasonCode_AI_TOOL_CALL_INVALID,
		},
		{
			name: "empty_text_turn_item",
			ctx:  chatCtx,
			msg: &runtimev1.ChatMessage{
				Role: "assistant",
				TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: ""}},
				}}}},
			},
			reason: runtimev1.ReasonCode_AI_INPUT_INVALID,
		},
		{
			name: "mixed_content_and_turn_items",
			ctx:  chatCtx,
			msg: &runtimev1.ChatMessage{
				Role:    "assistant",
				Content: "duplicate",
				TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "reply"}},
				}}}},
			},
			reason: runtimev1.ReasonCode_AI_INPUT_INVALID,
		},
	} {
		_, badErr := stack.aiSvc.ExecuteScenario(badCase.ctx, &runtimev1.ExecuteScenarioRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{
					{Role: "user", Content: "hi"},
					badCase.msg,
					{Role: "user", Content: "next"},
				}},
			}},
		})
		if gotReason, ok := grpcerr.ExtractReasonCode(badErr); !ok || gotReason != badCase.reason {
			t.Fatalf("TurnItems negative case %s: got err=%v reason=%v, want %v", badCase.name, badErr, gotReason, badCase.reason)
		}
	}

	// V05.2c: Positive Vision via owned RuntimeArtifact on custom-chat:latest; rejected on plain-chat:latest.
	if err := stack.aiSvc.runtimeArtifacts.Put("art-vision-1", runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    e2ePNGBytes,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.ollama", SubjectUserID: "acct-ollama"},
	}); err != nil {
		t.Fatalf("Put vision artifact: %v", err)
	}
	visionReq := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{
					Role: "user",
					Parts: []*runtimev1.ChatContentPart{
						{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT, Content: &runtimev1.ChatContentPart_Text{Text: "what is this?"}},
						{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF, Content: &runtimev1.ChatContentPart_ArtifactRef{ArtifactRef: &runtimev1.ChatContentArtifactRef{ArtifactId: "art-vision-1", MimeType: "image/png"}}},
					},
				}},
			},
		}},
	}
	if _, err := stack.aiSvc.ExecuteScenario(plainChatCtx, visionReq); err == nil {
		t.Fatal("expected non-vision model plain-chat:latest to reject image artifact")
	} else if gotReason, _ := grpcerr.ExtractReasonCode(err); gotReason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("plain vision reason = %v, want AI_MEDIA_OPTION_UNSUPPORTED", gotReason)
	}
	visionResp, err := stack.aiSvc.ExecuteScenario(chatCtx, visionReq)
	if err != nil || visionResp.GetOutput().GetTextGenerate().GetText() != "vision ok" {
		t.Fatalf("vision ExecuteScenario = %+v, err=%v", visionResp, err)
	}
	mu.Lock()
	visionImgs := lastChatReq["messages"].([]any)[0].(map[string]any)["images"].([]any)
	mu.Unlock()
	if len(visionImgs) != 1 || visionImgs[0] != base64.StdEncoding.EncodeToString(e2ePNGBytes) {
		t.Fatalf("unexpected vision base64 payload: %+v", visionImgs)
	}

	// V05.2d: Positive Tools sync + round-trip + streaming on custom-chat:latest; forced tool_choice & non-tools rejected.
	toolSchema, err := structpb.NewStruct(map[string]any{
		"type":       "object",
		"properties": map[string]any{"city": map[string]any{"type": "string"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	lookupTools := []*runtimev1.ToolSpec{{
		Kind:        runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION,
		Name:        "lookup",
		Description: "Lookup weather",
		InputSchema: toolSchema,
	}}
	// Non-tools model rejects tool definitions.
	if _, err := stack.aiSvc.ExecuteScenario(plainChatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "weather"}},
				Tools: lookupTools,
			},
		}},
	}); err == nil {
		t.Fatal("expected plain-chat:latest to reject tools")
	} else if gotReason, _ := grpcerr.ExtractReasonCode(err); gotReason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("non-tools reason = %v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", gotReason)
	}
	// Forced tool_choice (REQUIRED / TOOL) fails closed on custom-chat:latest.
	for _, forced := range []struct {
		mode runtimev1.ToolChoiceMode
		name string
	}{
		{runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED, ""},
		{runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL, "lookup"},
	} {
		_, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "weather"}},
					Tools:          lookupTools,
					ToolChoice:     forced.mode,
					ToolChoiceName: forced.name,
				},
			}},
		})
		if gotReason, _ := grpcerr.ExtractReasonCode(err); gotReason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
			t.Fatalf("forced tool_choice=%v reason=%v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", forced.mode, gotReason)
		}
	}
	// Sync tool call -> fallback ID + FINISH_REASON_TOOL_CALL.
	toolCallResp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Tokyo weather?"}},
				Tools:      lookupTools,
				ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
			},
		}},
	})
	if err != nil {
		t.Fatalf("ExecuteScenario(tools sync): %v", err)
	}
	if toolCallResp.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("FinishReason = %v, want FINISH_REASON_TOOL_CALL", toolCallResp.GetFinishReason())
	}
	gotCalls := toolCallResp.GetOutput().GetTextGenerate().GetToolCalls()
	if len(gotCalls) != 1 || gotCalls[0].GetId() != "call_0_0" ||
		gotCalls[0].GetName() != "lookup" || gotCalls[0].GetArgumentsJson() != `{"city":"Tokyo"}` {
		t.Fatalf("unexpected sync tool calls: %+v", gotCalls)
	}
	// Multi-turn tool result round-trip.
	toolResultResp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Tools: lookupTools,
				Input: []*runtimev1.ChatMessage{
					{Role: "user", Content: "Tokyo weather?"},
					{
						Role: "assistant",
						TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
							Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: gotCalls[0]},
						}}}},
					},
					{
						Role: "tool",
						TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{
							ToolCallId: gotCalls[0].GetId(),
							ToolName:   "lookup",
							Result:     structpb.NewStringValue("22C sunny"),
						}}}},
					},
				},
			},
		}},
	})
	if err != nil || toolResultResp.GetOutput().GetTextGenerate().GetText() != "tool roundtrip ok" {
		t.Fatalf("tool roundtrip resp=%+v err=%v", toolResultResp, err)
	}
	// Streaming tool call emits text delta, closes text item, emits ToolCall delta, completes with FINISH_REASON_TOOL_CALL.
	toolStream := &recordingScenarioStream{ctx: chatCtx}
	if err := stack.aiSvc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Kyoto weather?"}},
				Tools: lookupTools,
			},
		}},
	}, toolStream); err != nil {
		t.Fatalf("StreamScenario(tools): %v", err)
	}
	var streamedToolCall *runtimev1.ToolCall
	for _, ev := range toolStream.events {
		if tc := ev.GetDelta().GetTextOutputItem().GetToolCall(); tc != nil {
			streamedToolCall = tc
		}
	}
	lastToolEv := toolStream.events[len(toolStream.events)-1]
	if streamedToolCall == nil || streamedToolCall.GetName() != "lookup" || streamedToolCall.GetArgumentsJson() != `{"city":"Kyoto"}` ||
		lastToolEv.GetEventType() != runtimev1.StreamEventType_STREAM_EVENT_COMPLETED ||
		lastToolEv.GetCompleted().GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("unexpected tool stream: call=%+v last=%+v", streamedToolCall, lastToolEv)
	}

	// V05.3: Streaming NDJSON happy path + truncated stream failure (never COMPLETED).
	okStream := &recordingScenarioStream{ctx: chatCtx}
	if err := stack.aiSvc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "stream"}},
			},
		}},
	}, okStream); err != nil {
		t.Fatalf("StreamScenario(ollama ok): %v", err)
	}
	if okStream.events[0].GetStarted().GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL ||
		okStream.events[len(okStream.events)-1].GetEventType() != runtimev1.StreamEventType_STREAM_EVENT_COMPLETED {
		t.Fatalf("unexpected ok stream events: %+v", okStream.events)
	}

	breakNextStream.Store(true)
	brokenStream := &recordingScenarioStream{ctx: chatCtx}
	if err := stack.aiSvc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "truncate"}},
			},
		}},
	}, brokenStream); err != nil {
		t.Fatalf("StreamScenario(ollama broken) unexpected rpc err: %v", err)
	}
	lastBroken := brokenStream.events[len(brokenStream.events)-1]
	if lastBroken.GetEventType() != runtimev1.StreamEventType_STREAM_EVENT_FAILED ||
		lastBroken.GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_STREAM_BROKEN {
		t.Fatalf("broken stream last event = %+v, want FAILED + AI_STREAM_BROKEN", lastBroken)
	}

	// V06: Batch embed (truncate:false), over-length rejection, and live digest change -> new space_id!
	embedCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextEmbed,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "nomic-embed-text:latest",
	})
	embedReq := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama", SubjectUserId: "acct-ollama"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"first", "second"}},
		}},
	}
	showBeforeSteadyEmbed := showCalls.Load()
	embResp1, err := stack.aiSvc.ExecuteScenario(embedCtx, embedReq)
	if err != nil {
		t.Fatalf("ExecuteScenario(embed 1): %v", err)
	}
	if showCalls.Load() != showBeforeSteadyEmbed {
		t.Fatalf("expected steady-state text.embed to hit discoveryCache without extra /api/show calls, delta=%d", showCalls.Load()-showBeforeSteadyEmbed)
	}
	mu.Lock()
	truncVal, hasTrunc := lastEmbedReq["truncate"]
	mu.Unlock()
	if !hasTrunc || truncVal != false {
		t.Fatalf("/api/embed must send explicit truncate:false, got %v (present=%v)", truncVal, hasTrunc)
	}
	space1 := embResp1.GetOutput().GetTextEmbed().GetSpaceId()
	if len(embResp1.GetOutput().GetTextEmbed().GetVectors()) != 2 || !strings.HasPrefix(space1, "emb-v1-") {
		t.Fatalf("unexpected embed 1 output: %+v", embResp1.GetOutput().GetTextEmbed())
	}

	// Over-length error must fail cleanly.
	rejectOverLen.Store(true)
	if _, err := stack.aiSvc.ExecuteScenario(embedCtx, embedReq); err == nil {
		t.Fatal("expected over-length embedding request to fail")
	}
	rejectOverLen.Store(false)

	// Same-name model digest changes on Ollama -> MUST observe live digest and produce a DIFFERENT space_id!
	mu.Lock()
	embedDigest = "sha256:embed-digest-bbb"
	mu.Unlock()
	embResp2, err := stack.aiSvc.ExecuteScenario(embedCtx, embedReq)
	if err != nil {
		t.Fatalf("ExecuteScenario(embed 2): %v", err)
	}
	space2 := embResp2.GetOutput().GetTextEmbed().GetSpaceId()
	if space2 == space1 {
		t.Fatalf("V06 violated: digest change produced identical space_id %q", space1)
	}
}

func TestExternalE2E_V07_ComfyAPIV2RealAdapterRedirectAntiReplayAndRestartRecovery(t *testing.T) {
	const bearerToken = "v2-cloud-secret-bearer-token-555"
	firstSurvivePoll := make(chan struct{})
	notifySurvivePoll := sync.OnceFunc(func() { close(firstSurvivePoll) })

	var (
		mu                  sync.Mutex
		storageAuth         string
		originOutAuth       string
		lastJobsBodyRaw     []byte
		v2SubmitMode        string // "ok", "422_reuse", "lost_receipt", "survive_restart"
		reuseSubmitCalls    atomic.Int32
		lostSubmitCalls     atomic.Int32
		redirectToPlainHTTP atomic.Bool
		surviveReady        atomic.Bool
	)

	signedStorage := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		storageAuth = r.Header.Get("Authorization")
		mu.Unlock()
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(e2ePNGBytes2)
	}))
	defer signedStorage.Close()

	insecureStorage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(e2ePNGBytes2)
	}))
	defer insecureStorage.Close()

	v2Origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+bearerToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v2/assets":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"asset-v2-e2e-1","content_type":"image/png"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v2/jobs":
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			lastJobsBodyRaw = body
			mode := v2SubmitMode
			mu.Unlock()
			switch mode {
			case "422_reuse":
				reuseSubmitCalls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnprocessableEntity)
				_, _ = w.Write([]byte(`{"error":"idempotency_key_reuse","message":"key reused"}`))
			case "lost_receipt":
				lostSubmitCalls.Add(1)
				// Simulate abrupt connection drop mid-response after server received POST /api/v2/jobs.
				if hj, ok := w.(http.Hijacker); ok {
					if conn, _, err := hj.Hijack(); err == nil {
						_ = conn.Close()
						return
					}
				}
				w.WriteHeader(http.StatusBadGateway)
			case "survive_restart":
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusCreated)
				_, _ = w.Write([]byte(`{"id":"v2-survive-e2e-1","status":"pending"}`))
			default:
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusCreated)
				_, _ = w.Write([]byte(`{"id":"v2-ok-e2e-1","status":"pending"}`))
			}
		case r.Method == http.MethodGet && r.URL.Path == "/api/v2/jobs/v2-ok-e2e-1":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"v2-ok-e2e-1","status":"succeeded","outputs":[{"node_id":"9","type":"image","name":"res.png","url":"/api/v2/outputs/ok-1"}]}`))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v2/jobs/v2-survive-e2e-1":
			if !surviveReady.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				notifySurvivePoll()
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"v2-survive-e2e-1","status":"succeeded","outputs":[{"node_id":"9","type":"image","name":"rec.png","url":"/api/v2/outputs/ok-1"}]}`))
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/events"):
			http.NotFound(w, r) // Exercise polling path deterministically.
		case r.Method == http.MethodGet && r.URL.Path == "/api/v2/outputs/ok-1":
			mu.Lock()
			originOutAuth = r.Header.Get("Authorization")
			mu.Unlock()
			if redirectToPlainHTTP.Load() {
				http.Redirect(w, r, insecureStorage.URL+"/bad.png", http.StatusFound)
				return
			}
			http.Redirect(w, r, signedStorage.URL+"/signed/res.png?sig=abc", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer v2Origin.Close()

	pool := x509.NewCertPool()
	pool.AddCert(v2Origin.Certificate())
	pool.AddCert(signedStorage.Certificate())

	stack := newE2EStack(t, pool)
	desktopCtx := e2eDesktopPrincipalContext("acct-v07")
	ownerCtx := scenarioJobUserContext("app.v07", "acct-v07")

	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "V07 Comfy v2",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     v2Origin.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: bearerToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(v2): %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()
	i2iTargetID := e2eSaveI2IComfyTarget(t, stack.extSvc, desktopCtx, execID)
	basicTargetID := e2eSaveBasicComfyTarget(t, stack.extSvc, desktopCtx, execID)

	refArtID := "art-v07-ref"
	_ = stack.aiSvc.runtimeArtifacts.Put(refArtID, runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    e2ePNGBytes,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.v07", SubjectUserID: "acct-v07"},
	})

	// 1. Happy path: /api/v2/assets + /api/v2/jobs (complete workflow, NO top-level inputs) + HTTPS 302 strips Authorization!
	i2iCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   i2iTargetID,
	})
	subOK, err := stack.aiSvc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v07", SubjectUserId: "acct-v07"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "v2 signed", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, refArtID)}},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(v2 ok): %v", err)
	}
	doneOK := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, subOK.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	mu.Lock()
	jobsBody := append([]byte(nil), lastJobsBodyRaw...)
	gotOriginAuth := originOutAuth
	gotStorageAuth := storageAuth
	mu.Unlock()
	var parsedJobs map[string]any
	if err := json.Unmarshal(jobsBody, &parsedJobs); err != nil {
		t.Fatalf("unmarshal /api/v2/jobs body: %v", err)
	}
	if _, hasTopInputs := parsedJobs["inputs"]; hasTopInputs {
		t.Fatalf("V07 violated: /api/v2/jobs must NOT contain top-level 'inputs': %s", string(jobsBody))
	}
	if _, hasWorkflow := parsedJobs["workflow"]; !hasWorkflow {
		t.Fatalf("V07 violated: /api/v2/jobs missing 'workflow': %s", string(jobsBody))
	}
	if gotOriginAuth != "Bearer "+bearerToken {
		t.Fatalf("origin output download missing Bearer token, got %q", gotOriginAuth)
	}
	if gotStorageAuth != "" {
		t.Fatalf("V07 security violated: Authorization header leaked on 302 redirect to signed storage: %q", gotStorageAuth)
	}
	artRec, found := stack.aiSvc.runtimeArtifacts.Get(doneOK.GetJob().GetArtifacts()[0].GetArtifactId())
	if !found || !bytes.Equal(artRec.Bytes, e2ePNGBytes2) {
		t.Fatalf("v2 artifact mismatch: found=%v", found)
	}
	diskRaw, err := os.ReadFile(scenarioJobStorePathForLocalStatePath(stack.localStatePath))
	if err != nil || strings.Contains(string(diskRaw), bearerToken) {
		t.Fatalf("Bearer token leaked onto disk in scenario-jobs.json (err=%v)", err)
	}

	// 2. Non-HTTPS 302 redirect rejected; zero artifacts published.
	redirectToPlainHTTP.Store(true)
	basicCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   basicTargetID,
	})
	subBadRedir, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v07", SubjectUserId: "acct-v07"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "bad http redirect"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(bad redir): %v", err)
	}
	badRedirDone := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, subBadRedir.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
	if len(badRedirDone.GetJob().GetArtifacts()) != 0 {
		t.Fatalf("non-HTTPS redirect published artifacts: %+v", badRedirDone.GetJob().GetArtifacts())
	}
	redirectToPlainHTTP.Store(false)

	// 3. R10 / V07: Live 422 idempotency_key_reuse stays RUNNING + UNKNOWN + observation_issue (NO replay!),
	//    AND after restart without receipt -> FAILED / AI_EXECUTION_INTERRUPTED / OUTCOME_UNCERTAIN,
	//    while persisted-receipt job converges to COMPLETED after restart!
	mu.Lock()
	v2SubmitMode = "422_reuse"
	mu.Unlock()
	subReuse, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:           &runtimev1.ScenarioRequestHead{AppId: "app.v07", SubjectUserId: "acct-v07"},
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		IdempotencyKey: "e2e-v07-422-key",
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "422 reuse"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(422 reuse): %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		g, _ := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subReuse.GetJob().GetJobId()})
		if g.GetObservationIssue() != nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	liveReuse, err := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subReuse.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(422 reuse live): %v", err)
	}
	if liveReuse.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
		liveReuse.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN ||
		liveReuse.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_MEDIA_IDEMPOTENCY_CONFLICT {
		t.Fatalf("live 422 reuse state = status:%v outcome:%v issue:%v", liveReuse.GetJob().GetStatus(), liveReuse.GetJob().GetSubmissionOutcome(), liveReuse.GetObservationIssue())
	}
	if reuseSubmitCalls.Load() != 1 {
		t.Fatalf("422 idempotency_key_reuse replayed! calls=%d, want 1", reuseSubmitCalls.Load())
	}

	// Live lost-receipt (EOF / hijacked connection close mid-response) MUST also stay RUNNING + UNKNOWN + observation_issue with zero replay!
	mu.Lock()
	v2SubmitMode = "lost_receipt"
	mu.Unlock()
	subLost, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:           &runtimev1.ScenarioRequestHead{AppId: "app.v07", SubjectUserId: "acct-v07"},
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		IdempotencyKey: "e2e-v07-lost-receipt-key",
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "lost receipt"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(lost receipt): %v", err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		g, _ := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subLost.GetJob().GetJobId()})
		if g.GetObservationIssue() != nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	liveLost, err := stack.aiSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subLost.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(lost receipt live): %v", err)
	}
	if liveLost.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
		liveLost.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN ||
		liveLost.GetObservationIssue() == nil {
		t.Fatalf("live lost receipt state = status:%v outcome:%v issue:%v", liveLost.GetJob().GetStatus(), liveLost.GetJob().GetSubmissionOutcome(), liveLost.GetObservationIssue())
	}
	if lostSubmitCalls.Load() != 1 {
		t.Fatalf("lost receipt replayed! calls=%d, want 1", lostSubmitCalls.Load())
	}

	// Submit second job that gets persisted receipt v2-survive-e2e-1 then hits 503 during poll.
	mu.Lock()
	v2SubmitMode = "survive_restart"
	mu.Unlock()
	subSurvive, err := stack.aiSvc.SubmitScenarioJob(basicCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v07", SubjectUserId: "acct-v07"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "survive restart"},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(survive): %v", err)
	}
	select {
	case <-firstSurvivePoll:
	case <-time.After(5 * time.Second):
		t.Fatal("the original Runtime did not poll the accepted job")
	}
	shutdownCtx, cancelShutdown := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelShutdown()
	if err := stack.aiSvc.DrainRuntimeJobs(shutdownCtx); err != nil {
		t.Fatalf("drain jobs before restart: %v", err)
	}

	restartedAI, err := New(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, config.Config{LocalStatePath: stack.localStatePath})
	if err != nil {
		t.Fatalf("restarted ai.New: %v", err)
	}
	restartedAI.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())
	restartedAI.SetExternalExecutorRegistry(stack.reg)
	restartedAI.SetExternalExecutorService(stack.extSvc)

	for _, tc := range []struct {
		name  string
		jobID string
	}{
		{"422_reuse", subReuse.GetJob().GetJobId()},
		{"lost_receipt", subLost.GetJob().GetJobId()},
	} {
		afterUncertain, err := restartedAI.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: tc.jobID})
		if err != nil {
			t.Fatalf("GetScenarioJob(after restart %s): %v", tc.name, err)
		}
		if afterUncertain.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
			afterUncertain.GetJob().GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED ||
			afterUncertain.GetJob().GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
			t.Fatalf("unexpected post-restart %s state: status=%v reason=%v interruption=%+v",
				tc.name, afterUncertain.GetJob().GetStatus(), afterUncertain.GetJob().GetReasonCode(), afterUncertain.GetJob().GetInterruption())
		}
	}

	surviveReady.Store(true)
	afterSurvive, err := restartedAI.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: subSurvive.GetJob().GetJobId()})
	if err != nil {
		t.Fatalf("GetScenarioJob(after restart survive): %v", err)
	}
	if afterSurvive.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED ||
		len(afterSurvive.GetJob().GetArtifacts()) != 1 {
		t.Fatalf("expected persisted-receipt job to converge to COMPLETED after restart, got status=%v artifacts=%d issue=%v",
			afterSurvive.GetJob().GetStatus(), len(afterSurvive.GetJob().GetArtifacts()), afterSurvive.GetObservationIssue())
	}
}

func TestExternalE2E_V2MutationAcrossDownloadHandoffs(t *testing.T) {
	for _, moment := range []string{"before-create", "before-poll", "before-redirect", "during-final-download"} {
		t.Run(moment, func(t *testing.T) {
			var creates, polls, downloads, redirects, stops atomic.Int32
			arrived, resume := make(chan struct{}), make(chan struct{})
			release := sync.OnceFunc(func() { close(resume) })
			hold := func(ctx context.Context) {
				close(arrived)
				select {
				case <-resume:
				case <-ctx.Done():
				}
			}
			storage := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				redirects.Add(1)
				if r.Header.Get("Authorization") != "" {
					t.Error("credential sent to redirect destination")
				}
				if moment == "during-final-download" {
					hold(r.Context())
				}
				w.Header().Set("Content-Type", "image/png")
				_, _ = w.Write(e2ePNGBytes)
			}))
			defer storage.Close()
			origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer original" {
					t.Error("replacement credential used on original Job")
				}
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/api/v2/jobs":
					creates.Add(1)
					if moment == "before-poll" {
						hold(r.Context())
					}
					w.WriteHeader(http.StatusCreated)
					_, _ = io.WriteString(w, `{"id":"original-job","status":"pending"}`)
				case "/api/v2/jobs/original-job":
					if r.Method != http.MethodGet {
						stops.Add(1)
						return
					}
					polls.Add(1)
					_, _ = io.WriteString(w, `{"id":"original-job","status":"succeeded","outputs":[{"node_id":"9","type":"image","name":"res.png","url":"/api/v2/outputs/1"}]}`)
				case "/api/v2/outputs/1":
					downloads.Add(1)
					if moment == "before-redirect" {
						hold(r.Context())
					}
					http.Redirect(w, r, storage.URL+"/result.png", http.StatusFound)
				default:
					stops.Add(1)
					http.NotFound(w, r)
				}
			}))
			defer origin.Close()
			defer release()
			pool := x509.NewCertPool()
			pool.AddCert(origin.Certificate())
			pool.AddCert(storage.Certificate())
			stack := newE2EStack(t, pool)
			if moment == "before-create" {
				// Pause after the endpoint was opened and before Client.Do.
				stack.aiSvc.scenarioJobs.persistenceFailure = func(attempt scenarioJobPersistenceAttempt) error {
					if attempt.Operation == scenarioJobPersistTransition && attempt.Status == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING {
						hold(t.Context())
					}
					return nil
				}
			}
			desktop := e2eDesktopPrincipalContext("acct-v2")
			owner := scenarioJobUserContext("app.v2", "acct-v2")
			created, err := stack.extSvc.CreateExternalExecutor(desktop, &runtimev1.CreateExternalExecutorRequest{
				DisplayName: "V2 admission", AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2,
				Locality: runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST, BaseUrl: origin.URL,
				AuthKind: runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN, BearerToken: "original",
			})
			if err != nil {
				t.Fatal(err)
			}
			execID := created.GetExecutor().GetExecutorId()
			ctx := executionintent.WithIntent(owner, executionintent.Intent{
				CapabilityContract: aicapabilities.ImageGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
				ExternalExecutorRef: execID, ExternalTargetRef: e2eSaveBasicComfyTarget(t, stack.extSvc, desktop, execID),
			})
			sub, err := stack.aiSvc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
				Head:         &runtimev1.ScenarioRequestHead{AppId: "app.v2", SubjectUserId: "acct-v2"},
				ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
				Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
					ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "admission"},
				}},
			})
			if err != nil {
				t.Fatal(err)
			}
			id := sub.GetJob().GetJobId()
			select {
			case <-arrived:
			case <-time.After(5 * time.Second):
				t.Fatal("request did not reach the expected handoff")
			}
			mutation := externalexecservice.ExecutorMutations{BearerToken: proto.String("replacement")}
			if moment == "during-final-download" {
				disabled := externalexec.StatusDisabled
				mutation = externalexecservice.ExecutorMutations{Status: &disabled}
			}
			mutated := make(chan error, 1)
			go func() {
				_, updateErr := stack.extStore.UpdateExecutor("acct-v2", execID, mutation)
				mutated <- updateErr
			}()
			select {
			case err := <-mutated:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("executor guard held while waiting for a network response")
			}
			release()

			if moment == "before-create" {
				failed := waitForScenarioJobStatus(t, stack.aiSvc, owner, id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED)
				if failed.GetJob().GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED ||
					failed.GetJob().GetReasonCode() != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID || creates.Load() != 0 {
					t.Fatalf("local rejection before create: %v creates=%d", failed, creates.Load())
				}
				return
			}
			var wantPoll, wantRedirect int32
			if moment != "before-poll" {
				wantPoll = 1
			}
			if moment == "during-final-download" {
				wantRedirect = 1
				done := waitForScenarioJobStatus(t, stack.aiSvc, owner, id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
				if len(done.GetJob().GetArtifacts()) != 1 {
					t.Fatal("missing result of admitted download")
				}
				artifact, ok := stack.aiSvc.runtimeArtifacts.Get(done.GetJob().GetArtifacts()[0].GetArtifactId())
				if !ok || !bytes.Equal(artifact.Bytes, e2ePNGBytes) {
					t.Fatal("downloaded artifact was not committed intact")
				}
			} else {
				waitForExternalObservationIssue(t, stack.aiSvc, owner, id, "original-job", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
				if err := stack.aiSvc.DrainRuntimeJobs(t.Context()); err != nil {
					t.Fatal(err)
				}
				restarted, err := New(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, config.Config{LocalStatePath: stack.localStatePath})
				if err != nil {
					t.Fatal(err)
				}
				restarted.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())
				restarted.SetExternalExecutorRegistry(stack.reg)
				restarted.SetExternalExecutorService(stack.extSvc)
				waitForExternalObservationIssue(t, restarted, owner, id, "original-job", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
				canceled, err := restarted.CancelScenarioJob(owner, &runtimev1.CancelScenarioJobRequest{JobId: id})
				if err != nil || canceled.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED ||
					canceled.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
					t.Fatalf("local cancel after restart: %v %v", canceled, err)
				}
				observed, err := restarted.GetScenarioJob(owner, &runtimev1.GetScenarioJobRequest{JobId: id})
				if err != nil || observed.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID ||
					observed.GetJob().GetProviderJobId() != "original-job" {
					t.Fatalf("stop reconciliation after mutation: %v %v", observed, err)
				}
			}
			if creates.Load() != 1 || polls.Load() != wantPoll || downloads.Load() != wantPoll || redirects.Load() != wantRedirect || stops.Load() != 0 {
				t.Fatalf("creates=%d polls=%d downloads=%d redirects=%d stops=%d", creates.Load(), polls.Load(), downloads.Load(), redirects.Load(), stops.Load())
			}
		})
	}
}

type externalJobTestPolicy struct {
	restricted atomic.Bool
	unreadable atomic.Bool
	beforeRead func()
}

func (p *externalJobTestPolicy) SlotMinimumRoutePolicy(ctx context.Context, app, slot string) (runtimev1.RoutePolicyConstraint, bool) {
	if p.beforeRead != nil {
		p.beforeRead()
	}
	d, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || d.AppID != app || d.RegisteredAppSubject != "principal-1" || p.unreadable.Load() {
		return 0, false
	}
	if slot == "render" && p.restricted.Load() {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY, true
	}
	return 0, true
}

func TestExternalE2E_OriginalSlotAndFreshCancelPermit(t *testing.T) {
	const app = "nimi.realm-persona-studio"
	submit := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	get := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	cancel := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobCancel, localappop.AppOperationIDScenarioJobCancel)
	for _, action := range []string{"tightened", "unreadable", "tightened-before-download", "stop", "revoke-before-stop", "revoke-after-stop", "stop-without-restart"} {
		t.Run(action, func(t *testing.T) {
			var creates, polls, downloads, stops atomic.Int32
			policy := &externalJobTestPolicy{}
			auth := newNativeMediaWorkAuthorizer("account-1", app, "principal-1")
			polled := make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/api/v2/jobs":
					creates.Add(1)
					w.WriteHeader(http.StatusCreated)
					_, _ = io.WriteString(w, `{"id":"original","status":"pending"}`)
				case "/api/v2/jobs/original":
					if polls.Add(1) == 1 {
						close(polled)
						w.WriteHeader(http.StatusUnauthorized)
						return
					}
					policy.restricted.Store(true)
					_, _ = io.WriteString(w, `{"id":"original","status":"succeeded","outputs":[{"node_id":"9","type":"image","name":"res.png","url":"/api/v2/outputs/1"}]}`)
				case "/api/v2/jobs/original/cancel":
					stops.Add(1)
					if action == "revoke-after-stop" {
						auth.revoke()
					}
					_, _ = io.WriteString(w, `{"id":"original","status":"canceled"}`)
				default:
					downloads.Add(1)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			stack := newE2EStack(t, nil)
			desktop := e2eDesktopPrincipalContext("account-1")
			created, err := stack.extSvc.CreateExternalExecutor(desktop, &runtimev1.CreateExternalExecutorRequest{
				DisplayName: "Recovery", AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2,
				Locality: runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST, BaseUrl: server.URL,
				AuthKind: runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
			})
			if err != nil {
				t.Fatal(err)
			}
			id := created.GetExecutor().GetExecutorId()
			target := e2eSaveBasicComfyTarget(t, stack.extSvc, desktop, id)
			svc := stack.aiSvc
			_, err = svc.OverwriteAppAIConfig(protectedAppAIConfigPrincipalContext("account-1", app), &runtimev1.OverwriteAppAIConfigRequest{
				ExpectedRevision: "0", SlotId: proto.String("render"),
				Config: appAIConfig(app, &runtimev1.AIConfigCapabilityIntent{
					CapabilityContract: aicapabilities.ImageGenerate,
					Route:              &runtimev1.AIConfigCapabilityIntent_External{External: &runtimev1.AIConfigExternalIntent{ExecutorRef: id, TargetRef: target}},
				}),
			})
			if err != nil {
				t.Fatal(err)
			}
			svc.jobWorkAuthorizer, svc.requireJobWorkAuthority = auth, true
			svc.SetAppSlotRoutePolicyResolver(policy)
			sub, err := svc.SubmitLocalAppScenarioJob(submit, &runtimev1.SubmitLocalAppScenarioJobRequest{
				Selection: &runtimev1.AppAIConfigSelection{SlotId: "render"},
				Spec:      &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "render"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			jobID := sub.GetJob().GetJobId()
			select {
			case <-polled:
			case <-time.After(3 * time.Second):
				t.Fatalf("no original poll: %+v", svc.scenarioJobs.currentObservationIssue(jobID))
			}
			svc.scenarioJobs.runtimeWorkers.Wait()
			if action != "stop-without-restart" {
				svc, err = New(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, config.Config{LocalStatePath: stack.localStatePath})
				if err != nil {
					t.Fatal(err)
				}
				svc.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())
				svc.SetExternalExecutorRegistry(stack.reg)
				svc.SetExternalExecutorService(stack.extSvc)
				svc.jobWorkAuthorizer, svc.requireJobWorkAuthority = auth, true
				svc.SetAppSlotRoutePolicyResolver(policy)
			}
			wantPolls, wantStops := int32(1), int32(0)
			wantOutcome := runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED
			switch action {
			case "tightened", "unreadable", "tightened-before-download":
				policy.restricted.Store(action == "tightened")
				policy.unreadable.Store(action == "unreadable")
				if action == "tightened-before-download" {
					wantPolls++
				}
				resp, err := svc.GetLocalAppScenarioJob(get, &runtimev1.GetLocalAppScenarioJobRequest{JobId: jobID})
				if err != nil || resp.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
					resp.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
					t.Fatalf("denied recovery: %v %v", resp, err)
				}
			case "stop", "stop-without-restart":
				wantOutcome = runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED
				wantStops++
			case "revoke-before-stop":
				policy.beforeRead = auth.revoke
			case "revoke-after-stop":
				wantStops++
			}
			resp, err := svc.CancelLocalAppScenarioJob(cancel, &runtimev1.CancelLocalAppScenarioJobRequest{JobId: jobID})
			job, _ := svc.scenarioJobs.get(jobID)
			if err != nil || resp.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED ||
				job.GetStopOutcome() != wantOutcome || job.GetProviderJobId() != "original" {
				t.Fatalf("cancel: %v %v", job, err)
			}
			if creates.Load() != 1 || polls.Load() != wantPolls || downloads.Load() != 0 || stops.Load() != wantStops {
				t.Fatalf("creates=%d polls=%d downloads=%d stops=%d", creates.Load(), polls.Load(), downloads.Load(), stops.Load())
			}
		})
	}
}

func TestExternalE2E_ProtectedLocalAppWorkPermitAdoptionAndRevocation(t *testing.T) {
	var holdHistory atomic.Bool
	historyArrived := make(chan struct{}, 2)
	historyRelease := make(chan struct{})
	var promptSeq atomic.Int32
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	comfySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/system_stats":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"system":{"comfyui_version":"0.46.0"},"devices":[{"name":"cuda:0","type":"cuda"}]}`))
		case r.URL.Path == "/object_info":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(e2eDefaultComfyObjectInfo()))
		case r.URL.Path == "/ws":
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer func() { _ = conn.Close() }()
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		case r.URL.Path == "/prompt" && r.Method == http.MethodPost:
			id := fmt.Sprintf("work-prompt-%d", promptSeq.Add(1))
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"prompt_id":%q,"number":1,"node_errors":{}}`, id)
		case strings.HasPrefix(r.URL.Path, "/history/"):
			pid := strings.TrimPrefix(r.URL.Path, "/history/")
			if holdHistory.Load() {
				select {
				case historyArrived <- struct{}{}:
				default:
				}
				<-historyRelease
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{"9":{"images":[{"filename":"ok.png","subfolder":"","type":"output"}]}}}}`, pid)
		case r.URL.Path == "/view":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(e2ePNGBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer comfySrv.Close()

	stack := newE2EStack(t, nil)
	authorizer := newNativeMediaWorkAuthorizer("acct-work", "app.work", "work-subject")
	stack.aiSvc.jobWorkAuthorizer = authorizer
	stack.aiSvc.requireJobWorkAuthority = true

	desktopCtx := e2eDesktopPrincipalContext("acct-work")
	createdExec, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "WorkPermit ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     comfySrv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := createdExec.GetExecutor().GetExecutorId()
	targetID := e2eSaveBasicComfyTarget(t, stack.extSvc, desktopCtx, execID)

	writeCfgCtx := protectedAppAIConfigPrincipalContext("acct-work", "app.work")
	extCfg := appAIConfig("app.work", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.ImageGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_External{
			External: &runtimev1.AIConfigExternalIntent{ExecutorRef: execID, TargetRef: targetID},
		},
	})
	if _, err := stack.aiSvc.OverwriteAppAIConfig(writeCfgCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: extCfg, ExpectedRevision: "0"}); err != nil {
		t.Fatalf("OverwriteAppAIConfig: %v", err)
	}

	decision := func(op accountservice.LocalAppOperation, cap string) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID:            "acct-work",
			AppID:                "app.work",
			RegisteredAppSubject: "work-subject",
			Operation:            op,
			AuthorityClass:       localappop.AuthorityClassAppAccess,
			OperationCapability:  cap,
		})
	}
	submitCtx := decision(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	getCtx := decision(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)

	// 1. Happy path: workPermit MUST be adopted so SubmitLocalAppScenarioJob's defer does NOT
	// revoke execution authority with APP_SCOPE_FORBIDDEN before ComfyUI dispatch!
	req := &runtimev1.SubmitLocalAppScenarioJobRequest{
		ClientSubmissionId: "audit-render-action",
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "adopt permit"},
		},
	}
	ignoredControl := proto.Clone(req).(*runtimev1.SubmitLocalAppScenarioJobRequest)
	ignoredControl.GetImageGenerate().Style = "unmapped style"
	if _, err := stack.aiSvc.SubmitLocalAppScenarioJob(submitCtx, ignoredControl); err == nil {
		t.Fatal("unmapped image style reported successful submission")
	}
	subResp, err := stack.aiSvc.SubmitLocalAppScenarioJob(submitCtx, req)
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	var job *runtimev1.LocalAppScenarioJob
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		g, gErr := stack.aiSvc.GetLocalAppScenarioJob(getCtx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: subResp.GetJob().GetJobId()})
		if gErr != nil {
			t.Fatalf("GetLocalAppScenarioJob: %v", gErr)
		}
		job = g.GetJob()
		if isTerminalScenarioJobStatus(job.GetStatus()) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.GetArtifacts()) != 1 {
		t.Fatalf("protected LocalApp external job failed: status=%v reason=%v detail=%q artifacts=%d",
			job.GetStatus(), job.GetReasonCode(), job.GetReasonDetail(), len(job.GetArtifacts()))
	}
	recovered, err := stack.aiSvc.GetLocalAppScenarioJob(getCtx, &runtimev1.GetLocalAppScenarioJobRequest{ClientSubmissionId: req.ClientSubmissionId})
	if err != nil || recovered.GetJob().GetJobId() != job.GetJobId() {
		t.Fatalf("action lookup did not recover original external job: %v", err)
	}
	repeated, err := stack.aiSvc.SubmitLocalAppScenarioJob(submitCtx, req)
	if err != nil || repeated.GetJob().GetJobId() != job.GetJobId() {
		t.Fatalf("repeated protected submit did not return original external job: %v", err)
	}
	changed := proto.Clone(req).(*runtimev1.SubmitLocalAppScenarioJobRequest)
	changed.GetImageGenerate().Prompt = "different inputs"
	if _, err := stack.aiSvc.SubmitLocalAppScenarioJob(submitCtx, changed); err == nil {
		t.Fatal("different inputs reused a protected submission identity")
	}
	if promptSeq.Load() != 1 {
		t.Fatalf("expected ComfyUI /prompt to be dispatched once, got %d", promptSeq.Load())
	}
	authorizer.mu.Lock()
	remainingLive := len(authorizer.live)
	authorizer.mu.Unlock()
	if remainingLive != 0 {
		t.Fatalf("expected workPermit to be released after COMPLETED, still live=%d", remainingLive)
	}

	// 2. Mid-flight work authority revocation must block publication cleanly.
	holdHistory.Store(true)
	subRevoke, err := stack.aiSvc.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "revoke mid-flight"},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob(revoke): %v", err)
	}
	select {
	case <-historyArrived:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for ComfyUI /history poll before revocation")
	}
	authorizer.revoke()
	close(historyRelease)

	// Verify revoked job transitions to FAILED / APP_SCOPE_FORBIDDEN without publishing artifacts.
	var revokedJob *runtimev1.ScenarioJob
	revDeadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(revDeadline) {
		if j, ok := stack.aiSvc.scenarioJobs.get(subRevoke.GetJob().GetJobId()); ok && j != nil {
			revokedJob = j
			if isTerminalScenarioJobStatus(j.GetStatus()) {
				break
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	if revokedJob == nil || revokedJob.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
		revokedJob.GetReasonCode() != runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN || len(revokedJob.GetArtifacts()) != 0 {
		t.Fatalf("revoked job must fail with APP_SCOPE_FORBIDDEN and 0 artifacts, got %+v", revokedJob)
	}
}

func TestExternalE2E_OllamaConsecutiveNoIDToolCalls(t *testing.T) {
	var (
		mu          sync.Mutex
		chatReqRaw  []string
		chatTurnNum int
	)

	ollamaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/version":
			_, _ = w.Write([]byte(`{"version":"0.40.19"}`))
		case "/api/tags":
			_, _ = w.Write([]byte(`{"models":[{"name":"tool-chat:latest","model":"tool-chat:latest","digest":"sha256:tool-chat-1","size":1000000}]}`))
		case "/api/show":
			_, _ = w.Write([]byte(`{"capabilities":["completion","tools"],"model_info":{"llama.context_length":8192}}`))
		case "/api/chat":
			rawBody, _ := io.ReadAll(r.Body)
			mu.Lock()
			chatReqRaw = append(chatReqRaw, string(rawBody))
			chatTurnNum++
			turn := chatTurnNum
			mu.Unlock()
			switch turn {
			case 1:
				// Turn 1: Ollama omits tool_call.id (matching official Ollama format).
				_, _ = w.Write([]byte(`{
					"model": "tool-chat:latest",
					"message": {
						"role": "assistant",
						"content": "",
						"tool_calls": [
							{"function": {"name": "lookup_order", "arguments": {"order_id": 9007199254740993}}}
						]
					},
					"done": true,
					"done_reason": "stop",
					"prompt_eval_count": 12,
					"eval_count": 6
				}`))
			case 2:
				// Turn 2: Ollama emits another tool call, again omitting tool_call.id.
				_, _ = w.Write([]byte(`{
					"model": "tool-chat:latest",
					"message": {
						"role": "assistant",
						"content": "",
						"tool_calls": [
							{"function": {"name": "lookup_shipment", "arguments": {"ticket": 9223372036854775807}}}
						]
					},
					"done": true,
					"done_reason": "stop",
					"prompt_eval_count": 20,
					"eval_count": 6
				}`))
			case 3:
				// Turn 3: Final assistant response after both consecutive tool calls complete.
				_, _ = w.Write([]byte(`{
					"model": "tool-chat:latest",
					"message": {"role": "assistant", "content": "Order 9007199254740993 is delivered."},
					"done": true,
					"done_reason": "stop",
					"prompt_eval_count": 28,
					"eval_count": 9
				}`))
			default:
				http.Error(w, "unexpected extra turn", http.StatusInternalServerError)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer ollamaSrv.Close()

	stack := newE2EStack(t, nil)
	desktopCtx := e2eDesktopPrincipalContext("acct-ollama-tools")
	ownerCtx := scenarioJobUserContext("app.ollama.tools", "acct-ollama-tools")

	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "E2E Ollama Tools",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     ollamaSrv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()

	chatCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "tool-chat:latest",
	})

	orderSchema, err := structpb.NewStruct(map[string]any{
		"type":       "object",
		"properties": map[string]any{"order_id": map[string]any{"type": "integer"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	shipmentSchema, err := structpb.NewStruct(map[string]any{
		"type":       "object",
		"properties": map[string]any{"ticket": map[string]any{"type": "integer"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	tools := []*runtimev1.ToolSpec{
		{
			Kind:        runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION,
			Name:        "lookup_order",
			Description: "Lookup order details",
			InputSchema: orderSchema,
		},
		{
			Kind:        runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION,
			Name:        "lookup_shipment",
			Description: "Lookup shipment status",
			InputSchema: shipmentSchema,
		},
	}

	// Turn 1: initial user prompt -> no-ID tool call #1.
	turn1Resp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama.tools", SubjectUserId: "acct-ollama-tools"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Where is my order?"}},
				Tools:      tools,
				ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
			},
		}},
	})
	if err != nil {
		t.Fatalf("turn 1 ExecuteScenario: %v", err)
	}
	if turn1Resp.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("turn 1 FinishReason = %v, want FINISH_REASON_TOOL_CALL", turn1Resp.GetFinishReason())
	}
	turn1Calls := turn1Resp.GetOutput().GetTextGenerate().GetToolCalls()
	if len(turn1Calls) != 1 || turn1Calls[0].GetName() != "lookup_order" || turn1Calls[0].GetArgumentsJson() != `{"order_id":9007199254740993}` {
		t.Fatalf("unexpected turn 1 tool calls: %+v", turn1Calls)
	}
	call1 := turn1Calls[0]

	// Turn 2: pass turn 1 history + tool result -> receives no-ID tool call #2.
	turn2History := []*runtimev1.ChatMessage{
		{Role: "user", Content: "Where is my order?"},
		{
			Role: "assistant",
			TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
				Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: call1},
			}}}},
		},
		{
			Role: "tool",
			TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{
				ToolCallId: call1.GetId(),
				ToolName:   "lookup_order",
				Result:     structpb.NewStringValue("shipment ticket 9223372036854775807"),
			}}}},
		},
	}
	turn2Resp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama.tools", SubjectUserId: "acct-ollama-tools"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input:      turn2History,
				Tools:      tools,
				ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
			},
		}},
	})
	if err != nil {
		t.Fatalf("turn 2 ExecuteScenario: %v", err)
	}
	if turn2Resp.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("turn 2 FinishReason = %v, want FINISH_REASON_TOOL_CALL", turn2Resp.GetFinishReason())
	}
	turn2Calls := turn2Resp.GetOutput().GetTextGenerate().GetToolCalls()
	if len(turn2Calls) != 1 || turn2Calls[0].GetName() != "lookup_shipment" || turn2Calls[0].GetArgumentsJson() != `{"ticket":9223372036854775807}` {
		t.Fatalf("unexpected turn 2 tool calls: %+v", turn2Calls)
	}
	call2 := turn2Calls[0]
	if call1.GetId() == call2.GetId() {
		t.Fatalf("consecutive no-ID Ollama tool calls collided on identical synthetic ID %q", call1.GetId())
	}

	// Turn 3: pass BOTH turns' complete history + tool results -> MUST NOT hit AI_TOOL_CALL_INVALID and returns final text!
	turn3History := append(append([]*runtimev1.ChatMessage(nil), turn2History...),
		&runtimev1.ChatMessage{
			Role: "assistant",
			TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
				Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: call2},
			}}}},
		},
		&runtimev1.ChatMessage{
			Role: "tool",
			TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{
				ToolCallId: call2.GetId(),
				ToolName:   "lookup_shipment",
				Result:     structpb.NewStringValue("delivered"),
			}}}},
		},
	)
	turn3Resp, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama.tools", SubjectUserId: "acct-ollama-tools"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input:      turn3History,
				Tools:      tools,
				ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
			},
		}},
	})
	if err != nil {
		t.Fatalf("turn 3 ExecuteScenario failed (must not collide with AI_TOOL_CALL_INVALID): %v", err)
	}
	if turn3Resp.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_STOP ||
		turn3Resp.GetOutput().GetTextGenerate().GetText() != "Order 9007199254740993 is delivered." {
		t.Fatalf("unexpected turn 3 response: finish=%v text=%q", turn3Resp.GetFinishReason(), turn3Resp.GetOutput().GetTextGenerate().GetText())
	}

	mu.Lock()
	finalWire := chatReqRaw[len(chatReqRaw)-1]
	mu.Unlock()
	if !strings.Contains(finalWire, `"order_id":9007199254740993`) || !strings.Contains(finalWire, `"ticket":9223372036854775807`) {
		t.Fatalf("turn 3 wire replay lost >2^53 integer arguments: %s", finalWire)
	}
	if !strings.Contains(finalWire, call1.GetId()) || !strings.Contains(finalWire, call2.GetId()) {
		t.Fatalf("turn 3 wire replay missing distinct tool call IDs (%q, %q): %s", call1.GetId(), call2.GetId(), finalWire)
	}
}

func TestE2EOllamaExecuteScenarioPreservesTypedExecutionDiagnosticWithoutLeakingOriginOrSecret(t *testing.T) {
	const secretToken = "ollama-diag-secret-tok-771"
	var calls atomic.Int32
	ollamaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tags":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"models":[{"name":"bad-json:latest","digest":"sha256:badjson"}]}`))
		case "/api/show":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"capabilities":["completion"]}`))
		case "/api/chat":
			w.Header().Set("Content-Type", "application/json")
			if calls.Add(1) == 2 {
				_, _ = w.Write([]byte(`{"message":{"role":"assistant","content":"private rejected text"},"done":true,"done_reason":"stop","prompt_eval_count":19,"eval_count":7}`))
				return
			}
			// Malformed JSON response triggers Ollama wireDecodeError(execute_text_sync.decode).
			_, _ = w.Write([]byte(`{"model":"bad-json:latest","message":`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ollamaSrv.Close()

	stack := newE2EStack(t, nil)
	desktopCtx := e2eDesktopPrincipalContext("acct-ollama-diag")
	ownerCtx := scenarioJobUserContext("app.ollama.diag", "acct-ollama-diag")

	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "E2E Ollama Invalid JSON",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     ollamaSrv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: secretToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()

	chatCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "bad-json:latest",
	})

	_, err = stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama.diag", SubjectUserId: "acct-ollama-diag"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}},
			},
		}},
	})
	if err == nil {
		t.Fatal("expected ExecuteScenario to fail on malformed Ollama JSON")
	}

	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID (err=%v)", reason, ok, err)
	}
	diag, ok := aidiagnostic.Extract(err)
	if !ok {
		t.Fatalf("expected typed ExecutionDiagnostic on sanitized Ollama error, got none (err=%v)", err)
	}
	if diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.chat" || diag.Field != "execute_text_sync.decode" {
		t.Fatalf("unexpected ExecutionDiagnostic: %+v", diag)
	}
	st, ok := status.FromError(err)
	if !ok {
		t.Fatalf("expected gRPC status error, got %T", err)
	}
	var foundProtoDiag *runtimev1.ExecutionDiagnostic
	for _, detail := range st.Details() {
		if p, isDiag := detail.(*runtimev1.ExecutionDiagnostic); isDiag {
			foundProtoDiag = p
		}
	}
	if foundProtoDiag == nil ||
		foundProtoDiag.GetLayer() != runtimev1.RejectionLayer_REJECTION_LAYER_WIRE_DECODE ||
		foundProtoDiag.GetDialect() != "ollama.chat" ||
		foundProtoDiag.GetField() != "execute_text_sync.decode" {
		t.Fatalf("expected typed runtimev1.ExecutionDiagnostic proto detail, got %+v", foundProtoDiag)
	}
	for _, surface := range []string{err.Error(), st.Message(), diag.UpstreamMessage, foundProtoDiag.GetUpstreamMessage()} {
		if strings.Contains(surface, ollamaSrv.URL) || strings.Contains(surface, "127.0.0.1") || strings.Contains(surface, secretToken) {
			t.Fatalf("sanitized error leaked origin or token in %q", surface)
		}
	}

	out, err := stack.aiSvc.ExecuteScenario(chatCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ollama.diag", SubjectUserId: "acct-ollama-diag"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
			Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "return JSON"}},
			ResponseFormat: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT},
		}}},
	})
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID || calls.Load() != 2 ||
		out.GetUsage().GetInputTokens() != 19 || out.GetUsage().GetOutputTokens() != 7 || out.GetOutput() != nil || out.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		t.Fatalf("rejected structure: response=%v calls=%d err=%v", out, calls.Load(), err)
	}

	// Verify sanitizeExternalExecError scrubs sensitive UpstreamMessage while keeping structured diagnostic fields.
	ep := externalexec.ResolvedEndpoint{
		BaseURL:     "http://10.20.30.40:11434",
		BearerToken: "secret-ep-tok-999",
	}
	rawDiagErr := aidiagnostic.New(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         "ollama.chat",
			Field:           "execute_text_sync.http",
			UpstreamStatus:  aidiagnostic.StatusPtr(502),
			UpstreamCode:    "bad_gateway",
			UpstreamMessage: "dial failed to http://10.20.30.40:11434 with secret-ep-tok-999",
			Retryable:       true,
		},
		"upstream failed",
	)
	sanitized := sanitizeExternalExecError(rawDiagErr, ep)
	sDiag, sOK := aidiagnostic.Extract(sanitized)
	if !sOK {
		t.Fatalf("expected diagnostic preserved after sanitization, got %v", sanitized)
	}
	if sDiag.Layer != aidiagnostic.UpstreamOrEngine ||
		sDiag.Dialect != "ollama.chat" ||
		sDiag.Field != "execute_text_sync.http" ||
		sDiag.UpstreamStatus == nil || *sDiag.UpstreamStatus != 502 ||
		sDiag.UpstreamCode != "bad_gateway" ||
		!sDiag.Retryable {
		t.Fatalf("unexpected sanitized diagnostic metadata: %+v", sDiag)
	}
	if sDiag.UpstreamMessage != "" {
		t.Fatalf("expected secret/origin-bearing UpstreamMessage to be scrubbed, got %q", sDiag.UpstreamMessage)
	}
}
