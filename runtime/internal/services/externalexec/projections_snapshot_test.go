package externalexec

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

func TestService_PersistedOllamaSnapshotZeroNetworkAndLifecycle(t *testing.T) {
	stateRoot := t.TempDir()
	ctxLen := uint64(4096)
	embedDim := uint32(768)
	const secretToken = "sk-ollama-snapshot-secret-999"

	ollamaStub := &stubEndpointInspector{
		kind: externalexec.AdapterOllama,
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "nomic-embed-text:latest",
				DisplayName:        "nomic-embed-text:latest",
				CapabilityContract: aicapabilities.TextEmbed,
				ContentSHA256:      "sha256:nomic-digest-v1",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "nomic-embed-text:latest",
					Digest:                "sha256:nomic-digest-v1",
					DeclaredCapabilities:  []string{"embedding"},
					SupportedCapabilities: []string{aicapabilities.TextEmbed},
					ContextLength:         &ctxLen,
					EmbeddingDimensions:   &embedDim,
				},
			},
		},
	}

	secrets := NewMemorySecretStore()
	store := NewStore(stateRoot, secrets)
	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(ollamaStub); err != nil {
		t.Fatalf("RegisterInspector: %v", err)
	}
	svc := New(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		store,
		reg,
		auditlog.New(256),
		WithHostResolver(&staticTestResolver{hosts: map[string][]string{"192.168.10.20": {"192.168.10.20"}}}),
	)

	ctx := acctCtx("acct-1")
	execResp, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "LAN Ollama",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN,
		BaseUrl:     "http://192.168.10.20:11434",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: secretToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()

	// Discover once to populate persisted versioned (digest, embedding_length) snapshot on disk.
	if _, err := svc.DiscoverExternalTargets(ctx, &runtimev1.DiscoverExternalTargetsRequest{ExecutorId: execID}); err != nil {
		t.Fatalf("DiscoverExternalTargets: %v", err)
	}
	if ollamaStub.discoverCalls.Load() != 1 {
		t.Fatalf("expected 1 discover call, got %d", ollamaStub.discoverCalls.Load())
	}

	// Verify persisted ollama_snapshots.json never contains base_url, raw IP, or Bearer token!
	snapFilePath := filepath.Join(store.StateDir(), ollamaSnapshotsFileName)
	rawDisk, err := os.ReadFile(snapFilePath)
	if err != nil {
		t.Fatalf("expected persisted ollama_snapshots.json at %s: %v", snapFilePath, err)
	}
	for _, secret := range []string{"192.168.10.20", "11434", secretToken} {
		if strings.Contains(string(rawDisk), secret) {
			t.Fatalf("ollama_snapshots.json leaked private value %q: %s", secret, string(rawDisk))
		}
	}

	// Simulate restart: new Store + new Service pointing to same stateRoot with a failing inspector.
	failingStub := &stubEndpointInspector{
		kind:        externalexec.AdapterOllama,
		discoverErr: io.ErrUnexpectedEOF,
	}
	restartedReg := externalexec.NewRegistry()
	_ = restartedReg.RegisterInspector(failingStub)
	restartedStore := NewStore(stateRoot, secrets)
	restartedSvc := New(slog.New(slog.NewTextHandler(io.Discard, nil)), restartedStore, restartedReg, auditlog.New(64))

	// Zero-network snapshot lookup MUST succeed across restart (even omitting :latest) with 0 outbound calls!
	snap, found, err := restartedSvc.LookupOllamaEmbeddingSnapshot("acct-1", execID, "nomic-embed-text")
	if err != nil || !found {
		t.Fatalf("LookupOllamaEmbeddingSnapshot after restart: found=%v err=%v", found, err)
	}
	if snap.SchemaVersion != externalexec.OllamaModelSnapshotVersion || snap.Digest != "sha256:nomic-digest-v1" || snap.EmbeddingLength != 768 || snap.ContextLength != 4096 {
		t.Fatalf("unexpected persisted snapshot: %+v", snap)
	}
	if failingStub.discoverCalls.Load() != 0 {
		t.Fatalf("LookupOllamaEmbeddingSnapshot must make 0 outbound calls, got %d", failingStub.discoverCalls.Load())
	}

	// Cross-account isolation: another account MUST NOT read acct-1's snapshot.
	if foreignSnap, foreignFound, foreignErr := restartedSvc.LookupOllamaEmbeddingSnapshot("acct-other", execID, "nomic-embed-text:latest"); foreignErr != nil || foreignFound {
		t.Fatalf("foreign account must not see snapshot: found=%v snap=%+v err=%v", foreignFound, foreignSnap, foreignErr)
	}

	// Disabled Ollama executor projection uses persisted snapshot with ZERO outbound calls.
	if _, err := restartedSvc.UpdateExternalExecutor(ctx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		Status:     runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED,
	}); err != nil {
		t.Fatalf("disable executor: %v", err)
	}
	resProj, state, _ := restartedSvc.ProjectEffectiveSelection(ctx, "acct-1", execID, "nomic-embed-text:latest", aicapabilities.TextEmbed)
	assertValidExternalResourceProjection(t, resProj)
	if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
		t.Fatalf("state = %v, want BLOCKED", state)
	}
	if resProj.GetTarget().GetContentSha256() != "sha256:nomic-digest-v1" ||
		resProj.GetTarget().GetEmbeddingDimensions() != 768 ||
		resProj.GetTarget().GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED ||
		resProj.GetTarget().GetCapabilityProfile().GetWireDialect() != "ollama.embed" {
		t.Fatalf("disabled ollama projection did not carry zero-network snapshot/profile: %+v", resProj.GetTarget())
	}
	if failingStub.discoverCalls.Load() != 0 {
		t.Fatalf("disabled ollama ProjectEffectiveSelection made %d outbound calls, want 0", failingStub.discoverCalls.Load())
	}

	// Changing base_url bumps generation and purges stale snapshots from disk.
	if _, err := restartedSvc.UpdateExternalExecutor(ctx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		BaseUrl:    proto.String("http://192.168.10.21:11434"),
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"base_url"}},
	}); err != nil {
		t.Fatalf("update base_url: %v", err)
	}
	if _, stillFound, err := restartedSvc.LookupOllamaEmbeddingSnapshot("acct-1", execID, "nomic-embed-text:latest"); err != nil || stillFound {
		t.Fatalf("stale snapshot must be purged when base_url changes: found=%v err=%v", stillFound, err)
	}
}

func TestService_CapabilityProfileProjectionsAndStrictRedaction(t *testing.T) {
	ctxLen := uint64(65536)
	embedDim := uint32(1024)
	const (
		comfySecretToken  = "tok-comfy-ultra-secret-abc"
		ollamaSecretToken = "tok-ollama-ultra-secret-xyz"
		privateComfyIP    = "192.168.77.88"
		privateOllamaIP   = "192.168.77.99"
	)

	// Intentionally leave CapabilityProfile == nil on Ollama stub targets to verify
	// projections.go deterministically derives CapabilityProfile from OllamaTargetMetadata!
	ollamaStub := &stubEndpointInspector{
		kind: externalexec.AdapterOllama,
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "qwen3-vl:32b",
				DisplayName:        "qwen3-vl:32b",
				CapabilityContract: aicapabilities.TextGenerate,
				SupportedFeatures:  []string{aicapabilities.FeatureInputImage},
				ContentSHA256:      "sha256:qwen3vl-digest",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "qwen3-vl:32b",
					Digest:                "sha256:qwen3vl-digest",
					DeclaredCapabilities:  []string{"completion", "tools", "thinking", "vision"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
			},
			{
				TargetID:           "bge-m3:latest",
				DisplayName:        "bge-m3:latest",
				CapabilityContract: aicapabilities.TextEmbed,
				ContentSHA256:      "sha256:bgem3-digest",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "bge-m3:latest",
					Digest:                "sha256:bgem3-digest",
					DeclaredCapabilities:  []string{"embedding"},
					SupportedCapabilities: []string{aicapabilities.TextEmbed},
					EmbeddingDimensions:   &embedDim,
				},
			},
		},
	}

	svc := newTestService(t, ollamaStub)
	ctx := acctCtx("acct-1")

	// 1. ComfyUI Server image.generate target with internal node IDs, secret checkpoint name, and private LAN IP.
	comfyServerExec, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Studio Comfy Server",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN,
		BaseUrl:     "http://" + privateComfyIP + ":8188",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: comfySecretToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(comfy_server): %v", err)
	}
	comfyServerID := comfyServerExec.GetExecutor().GetExecutorId()

	richImageWorkflow := &runtimev1.ExternalComfyWorkflowTemplate{
		ApiPromptJson: `{
			"node_ckpt_secret_4":  {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "private_studio_model_v9.safetensors"}},
			"node_pos_secret_6":   {"class_type": "CLIPTextEncode", "inputs": {"text": "secret template prompt"}},
			"node_neg_secret_7":   {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry"}},
			"node_ref0_secret_10": {"class_type": "LoadImage", "inputs": {"image": "portrait.png"}},
			"node_ref1_secret_11": {"class_type": "LoadImage", "inputs": {"image": "outfit.png"}},
			"node_mask_secret_12": {"class_type": "LoadImageMask", "inputs": {"image": "mask.png"}},
			"node_ks_secret_3":    {"class_type": "KSampler", "inputs": {"seed": 42, "denoise": 0.75}},
			"node_save_secret_9":  {"class_type": "SaveImage", "inputs": {"images": ["node_ks_secret_3", 0]}}
		}`,
		InputBindings: []*runtimev1.ExternalComfyInputBinding{
			{LogicalField: "prompt", NodeId: "node_pos_secret_6", InputKey: "text", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING, Required: true},
			{LogicalField: "negative_prompt", NodeId: "node_neg_secret_7", InputKey: "text", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING},
			{LogicalField: "seed", NodeId: "node_ks_secret_3", InputKey: "seed", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64, RandomizeWhenOmitted: true},
			{LogicalField: "denoise", NodeId: "node_ks_secret_3", InputKey: "denoise", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_FLOAT64},
			{LogicalField: "reference.image.0", NodeId: "node_ref0_secret_10", InputKey: "image", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF, Required: true},
			{LogicalField: "reference.image.1", NodeId: "node_ref1_secret_11", InputKey: "image", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF, Required: true},
			{LogicalField: "mask.image", NodeId: "node_mask_secret_12", InputKey: "image", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF},
		},
		OutputBindings: []*runtimev1.ExternalComfyOutputBinding{
			{OutputSlot: "result_image", NodeId: "node_save_secret_9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}

	savedImg, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         comfyServerID,
		DisplayName:        "Pose + Outfit + Mask",
		CapabilityContract: aicapabilities.ImageGenerate,
		SupportedFeatures:  []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: richImageWorkflow},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget(comfy_server image): %v", err)
	}

	// Adapter upload honesty: saving a video-input workflow on comfyui_server MUST be rejected,
	// while saving it on comfy_api_v2 MUST succeed!
	videoWorkflow := &runtimev1.ExternalComfyWorkflowTemplate{
		ApiPromptJson: `{
			"v_node_1": {"class_type": "LoadImage", "inputs": {"image": "first.png"}},
			"v_node_2": {"class_type": "LoadVideo", "inputs": {"video": "ref.mp4"}},
			"v_node_9": {"class_type": "SaveVideo", "inputs": {"videos": ["v_node_2", 0]}}
		}`,
		InputBindings: []*runtimev1.ExternalComfyInputBinding{
			{LogicalField: "first_frame.image", NodeId: "v_node_1", InputKey: "image", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF, Required: true},
			{LogicalField: "reference.video.0", NodeId: "v_node_2", InputKey: "video", ValueType: runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_VIDEO_REF, Required: true},
		},
		OutputBindings: []*runtimev1.ExternalComfyOutputBinding{
			{OutputSlot: "result_video", NodeId: "v_node_9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
		},
	}
	if _, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         comfyServerID,
		DisplayName:        "Disallowed Server Video Upload",
		CapabilityContract: aicapabilities.VideoGenerate,
		SupportedFeatures:  []string{aicapabilities.FeatureInputImage},
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: videoWorkflow},
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("comfyui_server must reject reference.video.0 input slot on save, got %v", err)
	}

	comfyV2Exec, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Studio Comfy V2",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD,
		BaseUrl:     "https://cloud.comfy.org",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: comfySecretToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(comfy_v2): %v", err)
	}
	comfyV2ID := comfyV2Exec.GetExecutor().GetExecutorId()

	if _, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         comfyV2ID,
		DisplayName:        "V2 FirstFrame + RefVideo",
		CapabilityContract: aicapabilities.VideoGenerate,
		SupportedFeatures:  []string{aicapabilities.FeatureInputImage},
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: videoWorkflow},
	}); err != nil {
		t.Fatalf("SaveExternalTarget(comfy_v2 video): %v", err)
	}

	// Verify ComfyUI image CapabilityProfile projection & zero redaction leaks.
	comfyProjs, err := svc.ListTargetProjections(ctx, "acct-1", comfyServerID, aicapabilities.ImageGenerate)
	if err != nil || len(comfyProjs) != 1 {
		t.Fatalf("ListTargetProjections(comfy_server): %+v err=%v", comfyProjs, err)
	}
	comfyProj := comfyProjs[0]
	if comfyProj.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("VerificationState = %v, want UNVERIFIED", comfyProj.GetVerificationState())
	}
	cp := comfyProj.GetCapabilityProfile()
	if cp == nil || cp.GetWireDialect() != "comfyui.workflow" {
		t.Fatalf("unexpected ComfyUI CapabilityProfile: %+v", cp)
	}
	if len(cp.GetInputRoles()) != 2 {
		t.Fatalf("expected 2 ComfyUI InputRoles (reference/image + mask/image), got %+v", cp.GetInputRoles())
	}
	refRole := cp.GetInputRoles()[0]
	if refRole.GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE ||
		refRole.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE ||
		refRole.GetMinItems() != 2 || refRole.GetMaxItems() != 2 ||
		refRole.GetCarrierMode() != runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_ARTIFACT_ONLY {
		t.Fatalf("unexpected reference InputRole: %+v", refRole)
	}
	imgDetail := cp.GetImage()
	if imgDetail == nil || !imgDetail.GetSupportsNegativePrompt() || !imgDetail.GetSupportsSeed() || !imgDetail.GetSupportsStrength() || len(imgDetail.GetSupportedOutputFormats()) != 1 || imgDetail.GetSupportedOutputFormats()[0] != "png" {
		t.Fatalf("unexpected ComfyUI ImageCapabilityProfile: %+v", imgDetail)
	}

	// Marshal ComfyUI projection to JSON & proto text and verify ZERO secret/graph/node/endpoint leaks!
	comfyJSON, err := protojson.Marshal(comfyProj)
	if err != nil {
		t.Fatalf("protojson.Marshal(comfyProj): %v", err)
	}
	comfyCombined := string(comfyJSON) + "\n" + comfyProj.String()
	for _, forbidden := range []string{
		privateComfyIP, comfySecretToken,
		"node_ckpt_secret_4", "node_pos_secret_6", "node_neg_secret_7",
		"node_ref0_secret_10", "node_ref1_secret_11", "node_mask_secret_12",
		"node_ks_secret_3", "node_save_secret_9",
		"private_studio_model_v9.safetensors", "secret template prompt",
		"CheckpointLoaderSimple", "CLIPTextEncode", "LoadImageMask", "KSampler", "SaveImage", "denoise",
	} {
		if strings.Contains(comfyCombined, forbidden) {
			t.Fatalf("ComfyUI target projection leaked forbidden secret/internal %q: %s", forbidden, comfyCombined)
		}
	}

	// Verify ProjectEffectiveSelection also carries the identical safe CapabilityProfile.
	effRes, effState, _ := svc.ProjectEffectiveSelection(ctx, "acct-1", comfyServerID, savedImg.GetTarget().GetTargetId(), aicapabilities.ImageGenerate)
	assertValidExternalResourceProjection(t, effRes)
	if effState != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || effRes.GetTarget().GetCapabilityProfile().GetWireDialect() != "comfyui.workflow" {
		t.Fatalf("ProjectEffectiveSelection(comfy) missing CapabilityProfile: %+v", effRes)
	}

	// Verify ComfyUI v2 video projection carries both first_frame/image and reference/video InputRoles with zero leaks.
	v2Projs, err := svc.ListTargetProjections(ctx, "acct-1", comfyV2ID, aicapabilities.VideoGenerate)
	if err != nil || len(v2Projs) != 1 {
		t.Fatalf("ListTargetProjections(comfy_v2): %+v err=%v", v2Projs, err)
	}
	v2CP := v2Projs[0].GetCapabilityProfile()
	if v2CP == nil || v2CP.GetWireDialect() != "comfyui.workflow" || len(v2CP.GetInputRoles()) != 2 {
		t.Fatalf("unexpected ComfyUI v2 video CapabilityProfile: %+v", v2CP)
	}
	v2JSON, _ := protojson.Marshal(v2Projs[0])
	for _, forbidden := range []string{"cloud.comfy.org", comfySecretToken, "v_node_1", "v_node_2", "v_node_9", "LoadVideo", "SaveVideo"} {
		if strings.Contains(string(v2JSON), forbidden) {
			t.Fatalf("ComfyUI v2 projection leaked %q: %s", forbidden, string(v2JSON))
		}
	}

	// 2. Ollama text.generate + text.embed CapabilityProfile derivation & redaction.
	ollamaExec, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Studio Ollama",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN,
		BaseUrl:     "http://" + privateOllamaIP + ":11434",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: ollamaSecretToken,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(ollama): %v", err)
	}
	ollamaID := ollamaExec.GetExecutor().GetExecutorId()

	ollamaProjs, err := svc.ListTargetProjections(ctx, "acct-1", ollamaID, "")
	if err != nil || len(ollamaProjs) != 2 {
		t.Fatalf("ListTargetProjections(ollama): %+v err=%v", ollamaProjs, err)
	}
	byTarget := make(map[string]*runtimev1.AIConfigExternalTargetProjection, len(ollamaProjs))
	for _, p := range ollamaProjs {
		byTarget[p.GetTargetRef()] = p
		pJSON, _ := protojson.Marshal(p)
		combined := string(pJSON) + "\n" + p.String()
		for _, forbidden := range []string{privateOllamaIP, ollamaSecretToken, "11434"} {
			if strings.Contains(combined, forbidden) {
				t.Fatalf("Ollama projection leaked private endpoint/secret %q: %s", forbidden, combined)
			}
		}
	}

	genProj := byTarget["qwen3-vl:32b"]
	if genProj == nil || genProj.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("unexpected qwen3-vl projection: %+v", genProj)
	}
	genCP := genProj.GetCapabilityProfile()
	if genCP == nil || genCP.GetWireDialect() != "ollama.chat" || genCP.GetContextWindowTokens() != 65536 {
		t.Fatalf("unexpected Ollama text CapabilityProfile: %+v", genCP)
	}
	if genCP.GetText() == nil || genCP.GetText().GetToolUse() == nil || genCP.GetText().GetReasoning() == nil || genCP.GetText().GetStructuredOutput() == nil || !genCP.GetText().GetSupportsStreaming() {
		t.Fatalf("Ollama text CapabilityProfile missing intersected behaviors: %+v", genCP.GetText())
	}
	if len(genCP.GetInputRoles()) != 1 || genCP.GetInputRoles()[0].GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE || genCP.GetInputRoles()[0].GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
		t.Fatalf("Ollama vision CapabilityProfile missing reference image input role: %+v", genCP.GetInputRoles())
	}

	embedProj := byTarget["bge-m3:latest"]
	if embedProj == nil || embedProj.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("unexpected bge-m3 projection: %+v", embedProj)
	}
	embedCP := embedProj.GetCapabilityProfile()
	if embedCP == nil || embedCP.GetWireDialect() != "ollama.embed" {
		t.Fatalf("unexpected Ollama embed CapabilityProfile: %+v", embedCP)
	}
	// ContextWindowTokens MUST remain nil when unknown (never fabricated).
	if embedCP.ContextWindowTokens != nil {
		t.Fatalf("unknown Ollama embed ContextWindowTokens must remain nil, got %d", *embedCP.ContextWindowTokens)
	}
	if embedProj.GetEmbeddingDimensions() != 1024 {
		t.Fatalf("EmbeddingDimensions = %d, want 1024", embedProj.GetEmbeddingDimensions())
	}
}

func TestFindDiscoveredTargetNormalizesStandardOllamaLatestTag(t *testing.T) {
	ctxLen := uint64(8192)
	ollamaStub := &stubEndpointInspector{
		kind: externalexec.AdapterOllama,
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "llama3.2:latest",
				DisplayName:        "llama3.2:latest",
				CapabilityContract: aicapabilities.TextGenerate,
				ContentSHA256:      "sha256:llama32-latest-digest",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "llama3.2:latest",
					Digest:                "sha256:llama32-latest-digest",
					DeclaredCapabilities:  []string{"completion"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
			},
		},
	}
	store := NewStore(t.TempDir(), NewMemorySecretStore())
	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(ollamaStub); err != nil {
		t.Fatalf("RegisterInspector: %v", err)
	}
	svc := New(slog.New(slog.NewTextHandler(io.Discard, nil)), store, reg, auditlog.New(64))
	ctx := acctCtx("acct-latest")
	execResp, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Local Ollama",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     "http://127.0.0.1:11434",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()

	// Target ref omitting ":latest" must match discovered "llama3.2:latest" cleanly.
	proj, state, _ := svc.ProjectEffectiveSelection(ctx, "acct-latest", execID, "llama3.2", aicapabilities.TextGenerate)
	if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || proj == nil || proj.GetTarget() == nil {
		t.Fatalf("ProjectEffectiveSelection(llama3.2) state=%v proj=%+v, want READY", state, proj)
	}
	if proj.GetTarget().GetCapabilityProfile().GetWireDialect() != "ollama.chat" || proj.GetTarget().GetContextLength() != ctxLen {
		t.Fatalf("unexpected normalized target projection: %+v", proj.GetTarget())
	}
}

func TestStore_OllamaSnapshotGenerationGuardAndSchemaValidation(t *testing.T) {
	store := NewStore(t.TempDir(), NewMemorySecretStore())
	rec, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-gen",
		DisplayName:    "Ollama Gen",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:11434",
		AuthKind:       externalexec.AuthNone,
	}, "", 0)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}
	if rec.Generation != 1 {
		t.Fatalf("initial generation = %d, want 1", rec.Generation)
	}

	// Unsupported SchemaVersion must fail closed.
	err = store.SaveAccountOllamaSnapshots("acct-gen", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion: 99,
		ModelName:     "nomic-embed:latest",
		Digest:        "sha256:bad-schema",
	}})
	if !errors.Is(err, ErrUnsupportedOllamaSnapshotSchema) {
		t.Fatalf("unsupported schema error = %v, want ErrUnsupportedOllamaSnapshotSchema", err)
	}

	// Gen-1 discovery persists cleanly.
	err = store.SaveAccountOllamaSnapshots("acct-gen", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:   externalexec.OllamaModelSnapshotVersion,
		ModelName:       "registry.local:5000/nomic-embed",
		Digest:          "sha256:gen1-digest",
		EmbeddingLength: 768,
	}})
	if err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(gen1): %v", err)
	}
	got, ok, err := store.GetAccountOllamaSnapshot("acct-gen", rec.ExecutorID, "registry.local:5000/nomic-embed:latest")
	if err != nil || !ok || got.Digest != "sha256:gen1-digest" || got.ExecutorGeneration != 1 {
		t.Fatalf("GetAccountOllamaSnapshot(gen1) = (%+v, ok=%v, err=%v)", got, ok, err)
	}

	// UpdateExecutor bumps generation to 2 and invalidates gen-1 snapshots.
	newURL := "http://127.0.0.1:11435"
	updated, err := store.UpdateExecutor("acct-gen", rec.ExecutorID, ExecutorMutations{BaseURL: &newURL})
	if err != nil || updated.Generation != 2 {
		t.Fatalf("UpdateExecutor = (%+v, err=%v), want generation 2", updated, err)
	}
	if _, ok, err := store.GetAccountOllamaSnapshot("acct-gen", rec.ExecutorID, "registry.local:5000/nomic-embed"); err != nil || ok {
		t.Fatalf("UpdateExecutor must invalidate old snapshots, got ok=%v err=%v", ok, err)
	}

	// Late in-flight gen-1 discovery MUST be rejected so it never overwrites gen-2!
	err = store.SaveAccountOllamaSnapshots("acct-gen", rec.ExecutorID, 1, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:   externalexec.OllamaModelSnapshotVersion,
		ModelName:       "registry.local:5000/nomic-embed",
		Digest:          "sha256:stale-gen1-overwrite",
		EmbeddingLength: 768,
	}})
	if !errors.Is(err, ErrStaleExecutorGeneration) {
		t.Fatalf("stale gen-1 write error = %v, want ErrStaleExecutorGeneration", err)
	}
	if _, ok, err := store.GetAccountOllamaSnapshot("acct-gen", rec.ExecutorID, "registry.local:5000/nomic-embed"); err != nil || ok {
		t.Fatalf("stale gen-1 write polluted gen-2 store: ok=%v err=%v", ok, err)
	}

	// Gen-2 write succeeds, then DeleteExecutor invalidates cleanly.
	err = store.SaveAccountOllamaSnapshots("acct-gen", rec.ExecutorID, 2, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:   externalexec.OllamaModelSnapshotVersion,
		ModelName:       "registry.local:5000/nomic-embed",
		Digest:          "sha256:gen2-digest",
		EmbeddingLength: 1024,
	}})
	if err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(gen2): %v", err)
	}
	if deleted, err := store.DeleteExecutor("acct-gen", rec.ExecutorID); err != nil || !deleted {
		t.Fatalf("DeleteExecutor = (%v, %v)", deleted, err)
	}
	if _, ok, err := store.GetOllamaSnapshot(rec.ExecutorID, "registry.local:5000/nomic-embed"); err != nil || ok {
		t.Fatalf("DeleteExecutor must clear snapshots, got ok=%v err=%v", ok, err)
	}
}

func TestStore_OllamaSnapshotStrictGenerationNoZeroBypassMonotonicOrderAndAtomicRead(t *testing.T) {
	stateDir := t.TempDir()
	store := NewStore(stateDir, NewMemorySecretStore())
	rec, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-strict",
		DisplayName:    "Ollama Strict",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:11434",
		AuthKind:       externalexec.AuthNone,
	}, "", 0)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}
	if rec.Generation != 1 {
		t.Fatalf("initial generation = %d, want 1", rec.Generation)
	}

	// 1. Writer rejects ExecutorGeneration == 0 (no generation-0 bypass!).
	err = store.SaveAccountOllamaSnapshots("acct-strict", rec.ExecutorID, 0, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:   externalexec.OllamaModelSnapshotVersion,
		ModelName:       "nomic-embed-text:latest",
		Digest:          "sha256:gen0-save",
		EmbeddingLength: 768,
	}})
	if !errors.Is(err, ErrStaleExecutorGeneration) {
		t.Fatalf("SaveAccountOllamaSnapshots(gen=0) error = %v, want ErrStaleExecutorGeneration", err)
	}

	// 2. Even if a legacy/tampered generation-0 snapshot exists on disk, EVERY reader MUST ignore it!
	gen0Disk, err := json.Marshal([]externalexec.OllamaModelSnapshot{{
		SchemaVersion:      externalexec.OllamaModelSnapshotVersion,
		ExecutorID:         rec.ExecutorID,
		ExecutorGeneration: 0,
		ModelName:          "nomic-embed-text:latest",
		Digest:             "sha256:gen0-on-disk",
		EmbeddingLength:    768,
		ObservedAt:         time.Now().UTC(),
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stateDir, ollamaSnapshotsFileName), gen0Disk, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := store.GetOllamaSnapshot(rec.ExecutorID, "nomic-embed-text:latest"); err != nil || ok {
		t.Fatalf("GetOllamaSnapshot must NEVER return ExecutorGeneration==0 snapshot, got ok=%v err=%v", ok, err)
	}
	if _, ok, err := store.GetAccountOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest"); err != nil || ok {
		t.Fatalf("GetAccountOllamaSnapshot must NEVER return ExecutorGeneration==0 snapshot, got ok=%v err=%v", ok, err)
	}
	if list, err := store.ListAccountOllamaSnapshots("acct-strict", rec.ExecutorID); err != nil || len(list) != 0 {
		t.Fatalf("ListAccountOllamaSnapshots must NEVER return ExecutorGeneration==0 snapshot, got %+v err=%v", list, err)
	}
	if _, _, ok, err := store.CheckExecutionAccessAndOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest"); err != nil || ok {
		t.Fatalf("CheckExecutionAccessAndOllamaSnapshot must NEVER return ExecutorGeneration==0 snapshot, got ok=%v err=%v", ok, err)
	}

	// 3. Monotonic ObservedAt ordering within the same generation:
	//    late older observation (old/768 at T-10s) MUST NOT regress new/1024 at T!
	tNew := time.Date(2026, 6, 1, 12, 0, 10, 0, time.UTC)
	tOld := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	if err := store.SaveAccountOllamaSnapshots("acct-strict", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:new",
		EmbeddingLength:     1024,
		ContextLength:       8192,
		CapabilityContracts: []string{aicapabilities.TextGenerate, aicapabilities.TextEmbed},
		ObservedAt:          tNew,
	}}); err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(new/1024): %v", err)
	}
	if err := store.SaveAccountOllamaSnapshots("acct-strict", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:old",
		EmbeddingLength:     768,
		ContextLength:       2048,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          tOld,
	}}); err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(old/768): %v", err)
	}
	got, ok, err := store.GetAccountOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest")
	if err != nil || !ok {
		t.Fatalf("GetAccountOllamaSnapshot after late older write: ok=%v err=%v", ok, err)
	}
	if got.Digest != "sha256:new" || got.EmbeddingLength != 1024 || got.ContextLength != 8192 || !got.ObservedAt.Equal(tNew) {
		t.Fatalf("late older same-gen observation regressed snapshot: got %+v, want sha256:new / 1024 / 8192", got)
	}

	// 4. Execution-time enrichment ONLY enriches when Digest matches (never replaces mismatched digest
	//    and never wipes ContextLength or non-embed CapabilityContracts).
	tLater := tNew.Add(5 * time.Second)
	if err := store.EnrichAccountOllamaSnapshot("acct-strict", rec.ExecutorID, rec.Generation, externalexec.OllamaModelSnapshot{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:old",
		EmbeddingLength:     768,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          tLater,
	}); err != nil {
		t.Fatalf("EnrichAccountOllamaSnapshot(mismatched digest): %v", err)
	}
	got, ok, err = store.GetAccountOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest")
	if err != nil || !ok || got.Digest != "sha256:new" || got.EmbeddingLength != 1024 || got.ContextLength != 8192 {
		t.Fatalf("mismatched-digest execution observation clobbered discovery snapshot: got %+v", got)
	}

	// When a discovered snapshot has EmbeddingLength==0 and matching Digest, execution-time observation enriches it
	// while preserving ContextLength and all CapabilityContracts.
	tV2 := tLater.Add(5 * time.Second)
	if err := store.SaveAccountOllamaSnapshots("acct-strict", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:v2-unknown-dim",
		EmbeddingLength:     0,
		ContextLength:       16384,
		CapabilityContracts: []string{aicapabilities.TextGenerate, aicapabilities.TextEmbed},
		ObservedAt:          tV2,
	}}); err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(v2-unknown-dim): %v", err)
	}
	if err := store.EnrichAccountOllamaSnapshot("acct-strict", rec.ExecutorID, rec.Generation, externalexec.OllamaModelSnapshot{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:v2-unknown-dim",
		EmbeddingLength:     1536,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          tV2.Add(time.Second),
	}); err != nil {
		t.Fatalf("EnrichAccountOllamaSnapshot(matching digest): %v", err)
	}
	got, ok, err = store.GetAccountOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest")
	if err != nil || !ok || got.Digest != "sha256:v2-unknown-dim" || got.EmbeddingLength != 1536 || got.ContextLength != 16384 {
		t.Fatalf("matching-digest enrichment failed: got %+v", got)
	}
	if !slices.Contains(got.CapabilityContracts, aicapabilities.TextGenerate) || !slices.Contains(got.CapabilityContracts, aicapabilities.TextEmbed) {
		t.Fatalf("enrichment dropped existing CapabilityContracts: %v", got.CapabilityContracts)
	}

	// 5. Atomic single-lock read returns consistent (executor, snapshot) with exact generation match
	//    even across concurrent generation bumps.
	atomicRec, atomicSnap, atomicOK, err := store.CheckExecutionAccessAndOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest")
	if err != nil || !atomicOK || atomicRec.Generation != 1 || atomicSnap.ExecutorGeneration != 1 {
		t.Fatalf("CheckExecutionAccessAndOllamaSnapshot(gen1) = (gen=%d, snapGen=%d, ok=%v, err=%v)", atomicRec.Generation, atomicSnap.ExecutorGeneration, atomicOK, err)
	}
	var wg sync.WaitGroup
	stop := make(chan struct{})
	var mismatchErr error
	var errMu sync.Mutex
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
				r, s, found, readErr := store.CheckExecutionAccessAndOllamaSnapshot("acct-strict", rec.ExecutorID, "nomic-embed-text:latest")
				if readErr != nil {
					continue
				}
				if found && (s.ExecutorGeneration == 0 || s.ExecutorGeneration != r.Generation) {
					errMu.Lock()
					mismatchErr = errors.New("cross-generation mismatch observed in atomic read")
					errMu.Unlock()
					return
				}
			}
		}
	}()
	for gen := uint64(2); gen <= 5; gen++ {
		nextURL := "http://127.0.0.1:1143" + string(rune('0'+gen))
		updated, upErr := store.UpdateExecutor("acct-strict", rec.ExecutorID, ExecutorMutations{BaseURL: &nextURL})
		if upErr != nil {
			t.Fatalf("UpdateExecutor(%d): %v", gen, upErr)
		}
		if saveErr := store.SaveAccountOllamaSnapshots("acct-strict", rec.ExecutorID, updated.Generation, []externalexec.OllamaModelSnapshot{{
			SchemaVersion:   externalexec.OllamaModelSnapshotVersion,
			ModelName:       "nomic-embed-text:latest",
			Digest:          "sha256:gen-" + string(rune('0'+gen)),
			EmbeddingLength: uint32(512 * gen),
			ObservedAt:      tV2.Add(time.Duration(gen) * time.Minute),
		}}); saveErr != nil {
			t.Fatalf("SaveAccountOllamaSnapshots(%d): %v", gen, saveErr)
		}
	}
	close(stop)
	wg.Wait()
	if mismatchErr != nil {
		t.Fatal(mismatchErr)
	}
}

func TestOllamaEnrichmentDoesNotAdvanceObservedAtOrBlockConcurrentDiscoveryCommit(t *testing.T) {
	store := NewStoreWithMemorySecrets(t.TempDir())
	rec, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-race",
		DisplayName:    "Ollama Race",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:11434",
		AuthKind:       externalexec.AuthNone,
	}, "", 0)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}

	t1 := time.Date(2026, 7, 1, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(10 * time.Second) // new discovery for new/1024 starts at t2
	t3 := t2.Add(10 * time.Second) // in-flight old/768 embedding finishes at t3 > t2

	// 1. Initial discovery snapshot at t1: old digest with unknown EmbeddingLength=0.
	if err := store.SaveAccountOllamaSnapshots("acct-race", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:old",
		EmbeddingLength:     0,
		ContextLength:       2048,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          t1,
	}}); err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(old at t1): %v", err)
	}

	// 2. While new discovery (t2) is in flight, an in-flight embedding against old
	//    finishes at t3 > t2 and enriches EmbeddingLength=768. ObservedAt MUST stay t1!
	if err := store.EnrichAccountOllamaSnapshot("acct-race", rec.ExecutorID, rec.Generation, externalexec.OllamaModelSnapshot{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:old",
		EmbeddingLength:     768,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          t3,
	}); err != nil {
		t.Fatalf("EnrichAccountOllamaSnapshot(old/768 at t3): %v", err)
	}
	afterEnrich, ok, err := store.GetAccountOllamaSnapshot("acct-race", rec.ExecutorID, "nomic-embed-text:latest")
	if err != nil || !ok {
		t.Fatalf("GetAccountOllamaSnapshot after enrich: ok=%v err=%v", ok, err)
	}
	if afterEnrich.Digest != "sha256:old" || afterEnrich.EmbeddingLength != 768 {
		t.Fatalf("enriched snapshot = %+v, want sha256:old / 768", afterEnrich)
	}
	if !afterEnrich.ObservedAt.Equal(t1) {
		t.Fatalf("enrichOllamaSnapshotLocked advanced ObservedAt to %v, want preserved discovery timestamp %v", afterEnrich.ObservedAt, t1)
	}

	// 3. Discovery that started at t2 now commits new/1024 with ObservedAt=t2.
	//    Store MUST commit new/1024 and Memory atomic lookup MUST return new/1024!
	if err := store.SaveAccountOllamaSnapshots("acct-race", rec.ExecutorID, rec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ModelName:           "nomic-embed-text:latest",
		Digest:              "sha256:new",
		EmbeddingLength:     1024,
		ContextLength:       8192,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          t2,
	}}); err != nil {
		t.Fatalf("SaveAccountOllamaSnapshots(new/1024 at t2): %v", err)
	}
	_, atomicSnap, atomicOK, err := store.CheckExecutionAccessAndOllamaSnapshot("acct-race", rec.ExecutorID, "nomic-embed-text:latest")
	if err != nil || !atomicOK {
		t.Fatalf("CheckExecutionAccessAndOllamaSnapshot after new/1024 commit: ok=%v err=%v", atomicOK, err)
	}
	if atomicSnap.Digest != "sha256:new" || atomicSnap.EmbeddingLength != 1024 || !atomicSnap.ObservedAt.Equal(t2) {
		t.Fatalf("Memory atomic lookup stuck on stale snapshot: got %+v, want sha256:new / 1024 / %v", atomicSnap, t2)
	}
}

func TestOllamaThinkingSurvivesRestartAndIsReplacedWithModelDigest(t *testing.T) {
	dir := t.TempDir()
	secrets := NewMemorySecretStore()
	store := NewStore(dir, secrets)
	rec, err := store.CreateExecutor(ExecutorRecord{OwnerAccountID: "owner", DisplayName: "Local service",
		AdapterKind: externalexec.AdapterOllama, Locality: externalexec.LocalitySameHost,
		BaseURL: "http://127.0.0.1:11434", AuthKind: externalexec.AuthNone}, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	svc := New(slog.Default(), store, externalexec.NewRegistry(), auditlog.New(16))
	save := func(digest string, values *externalexec.OllamaThinkingValues) {
		t.Helper()
		svc.persistDiscoveredOllamaSnapshots("owner", rec.ExecutorID, rec.Generation, []externalexec.DiscoveredTarget{{
			TargetID: "sample:latest", CapabilityContract: aicapabilities.TextGenerate,
			OllamaModel: &externalexec.OllamaTargetMetadata{ModelName: "sample:latest", Digest: digest, Thinking: values},
		}}, time.Now())
	}
	read := func() *runtimev1.ReasoningInputCapabilities {
		t.Helper()
		reopened := NewStore(dir, secrets)
		snap, ok, err := reopened.GetAccountOllamaSnapshot("owner", rec.ExecutorID, "sample")
		if err != nil || !ok {
			t.Fatalf("snapshot found=%v err=%v", ok, err)
		}
		profile, _, err := externalexec.DeriveOllamaCapabilityProfileFromSnapshot(aicapabilities.TextGenerate, &snap)
		if err != nil {
			t.Fatal(err)
		}
		return profile.Text.Reasoning
	}
	save("sha256:first", &externalexec.OllamaThinkingValues{Off: true, Levels: []string{"high"}})
	if got := read(); !got.GetSupportsDisabled() || !slices.Equal(got.GetEfforts(), []string{"high"}) {
		t.Fatalf("restored controls=%v", got)
	}
	save("sha256:second", nil)
	if got := read(); got != nil {
		t.Fatalf("different digest inherited thinking=%v", got)
	}
}
