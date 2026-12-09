package externalexec

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

type stubEndpointInspector struct {
	kind          externalexec.AdapterKind
	health        externalexec.EndpointHealth
	healthErr     error
	targets       []externalexec.DiscoveredTarget
	discoverErr   error
	lastEndpoint  externalexec.ResolvedEndpoint
	discoverCalls atomic.Int32
}

func (s *stubEndpointInspector) Kind() externalexec.AdapterKind { return s.kind }

func (s *stubEndpointInspector) CheckEndpoint(_ context.Context, ep externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	s.lastEndpoint = ep
	return s.health, s.healthErr
}

func (s *stubEndpointInspector) DiscoverTargets(_ context.Context, ep externalexec.ResolvedEndpoint, _ string) ([]externalexec.DiscoveredTarget, error) {
	s.lastEndpoint = ep
	s.discoverCalls.Add(1)
	if s.discoverErr != nil {
		return nil, s.discoverErr
	}
	return s.targets, nil
}

type staticTestResolver struct {
	hosts map[string][]string
}

func (r *staticTestResolver) LookupHost(_ context.Context, host string) ([]string, error) {
	if ips, ok := r.hosts[strings.ToLower(host)]; ok {
		return ips, nil
	}
	return []string{"127.0.0.1"}, nil
}

func newTestService(t *testing.T, inspectors ...externalexec.EndpointInspector) *Service {
	t.Helper()
	store := NewStoreWithMemorySecrets(t.TempDir())
	reg := externalexec.NewRegistry()
	for _, insp := range inspectors {
		if err := reg.RegisterInspector(insp); err != nil {
			t.Fatalf("RegisterInspector: %v", err)
		}
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	resolver := &staticTestResolver{
		hosts: map[string][]string{
			"localhost":       {"127.0.0.1"},
			"cloud.comfy.org": {"93.184.216.34"},
		},
	}
	return New(logger, store, reg, auditlog.New(256), WithHostResolver(resolver))
}

func acctCtx(accountID string) context.Context {
	return authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: accountID})
}

func sampleComfyWorkflow(promptText string) *runtimev1.ExternalComfyWorkflowTemplate {
	return &runtimev1.ExternalComfyWorkflowTemplate{
		ApiPromptJson: `{
			"3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 20}},
			"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "` + promptText + `"}},
			"9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
		}`,
		InputBindings: []*runtimev1.ExternalComfyInputBinding{
			{
				LogicalField: "prompt",
				NodeId:       "6",
				InputKey:     "text",
				ValueType:    runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING,
				Required:     true,
			},
			{
				LogicalField:         "seed",
				NodeId:               "3",
				InputKey:             "seed",
				ValueType:            runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64,
				MinInt:               proto.Int64(0),
				MaxInt:               proto.Int64(9223372036854775807),
				RandomizeWhenOmitted: true,
			},
		},
		OutputBindings: []*runtimev1.ExternalComfyOutputBinding{
			{
				OutputSlot:       "result_image",
				NodeId:           "9",
				OutputKey:        "images",
				ExpectedMimeType: "image/png",
				Required:         true,
			},
		},
	}
}

func TestService_AuthzBlocksUnauthenticatedLocalAppAndNonManagerPrincipals(t *testing.T) {
	svc := newTestService(t)
	req := &runtimev1.ListExternalExecutorsRequest{}

	// 1. Unauthenticated context rejected.
	if _, err := svc.ListExternalExecutors(context.Background(), req); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("unauthenticated: code=%v err=%v", status.Code(err), err)
	}

	// 2. Ordinary LocalApp context rejected with PermissionDenied!
	localAppCtx := accountservice.ContextWithAuthorizedLocalAppDecision(acctCtx("acct-1"), accountservice.LocalAppCallerDecision{
		RegisteredAppSubject: "org.nimiplatform.deeptutor",
		AccountID:            "acct-1",
	})
	if _, err := svc.ListExternalExecutors(localAppCtx, req); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("local app must be denied management RPC, got code=%v err=%v", status.Code(err), err)
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED {
		t.Fatalf("expected PRINCIPAL_UNAUTHORIZED, got %v (ok=%v)", reason, ok)
	}

	// 3. Non-manager bundled app protected principal rejected with PermissionDenied!
	invalidated := make(chan struct{})
	transportDone := make(chan struct{})
	bundledPrincipal := protectedprincipal.NewDirect(
		"org.nimiplatform.avatar",
		"bundled_avatar_v1",
		"bundled_avatar_v1",
		&runtimev1.AccountProjection{AccountId: "acct-1", RealmEnvironmentId: "dev"},
		1,
		invalidated,
		transportDone,
	)
	if _, err := svc.ListExternalExecutors(protectedprincipal.With(context.Background(), bundledPrincipal), req); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("bundled app principal must be denied, got code=%v err=%v", status.Code(err), err)
	}

	// 4. Valid Desktop account manager principal succeeds!
	desktopPrincipal := protectedprincipal.NewDirectDesktopAccountProduct(
		&runtimev1.AccountProjection{AccountId: "acct-1", RealmEnvironmentId: "dev"},
		1,
		invalidated,
		transportDone,
	)
	if _, err := svc.ListExternalExecutors(protectedprincipal.With(context.Background(), desktopPrincipal), req); err != nil {
		t.Fatalf("desktop account manager principal should succeed: %v", err)
	}

	// 5. Invalidated protected principal fails closed without falling back to authn!
	close(invalidated)
	staleCtx := protectedprincipal.With(acctCtx("acct-1"), desktopPrincipal)
	if _, err := svc.ListExternalExecutors(staleCtx, req); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("invalidated principal must return Unauthenticated, got code=%v err=%v", status.Code(err), err)
	}
}

func TestService_ExecutorCRUD_AccountIsolation_GenerationAndSecrets(t *testing.T) {
	svc := newTestService(t)
	ctxA := acctCtx("acct-A")
	ctxB := acctCtx("acct-B")

	// Reject metadata endpoint at Create time.
	if _, err := svc.CreateExternalExecutor(ctxA, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Bad LAN",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN,
		BaseUrl:     "http://169.254.169.254",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	}); err == nil {
		t.Fatalf("expected metadata endpoint rejection")
	}

	// Create auth_kind=NONE ComfyUI executor for acct-A.
	createResp, err := svc.CreateExternalExecutor(ctxA, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Local ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     "http://127.0.0.1:8188/",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execA := createResp.GetExecutor()
	if execA.GetBaseUrl() != "http://127.0.0.1:8188" || execA.GetGeneration() != 1 || execA.GetHasCredential() {
		t.Fatalf("unexpected created executor: %+v", execA)
	}

	// Create auth_kind=BEARER_TOKEN Cloud executor for acct-B.
	const cloudSecret = "sk-cloud-secret-acct-b-xyz"
	createB, err := svc.CreateExternalExecutor(ctxB, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Comfy Cloud B",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD,
		BaseUrl:     "https://cloud.comfy.org",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: cloudSecret,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(B): %v", err)
	}
	if !createB.GetExecutor().GetHasCredential() {
		t.Fatalf("expected HasCredential=true")
	}
	if strings.Contains(createB.String(), cloudSecret) {
		t.Fatalf("CreateExternalExecutor response leaked bearer token")
	}

	// Account isolation: acct-A sees only execA; acct-B cannot update or delete execA.
	listA, err := svc.ListExternalExecutors(ctxA, &runtimev1.ListExternalExecutorsRequest{})
	if err != nil || len(listA.GetExecutors()) != 1 || listA.GetExecutors()[0].GetExecutorId() != execA.GetExecutorId() {
		t.Fatalf("ListExternalExecutors(A) = %+v, err=%v", listA, err)
	}
	if _, err := svc.UpdateExternalExecutor(ctxB, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId:  execA.GetExecutorId(),
		DisplayName: proto.String("Hijack"),
	}); status.Code(err) != codes.NotFound {
		t.Fatalf("cross-account update must return NotFound, got %v", err)
	}
	if _, err := svc.DeleteExternalExecutor(ctxB, &runtimev1.DeleteExternalExecutorRequest{
		ExecutorId: execA.GetExecutorId(),
	}); status.Code(err) != codes.NotFound {
		t.Fatalf("cross-account delete must return NotFound, got %v", err)
	}

	// Update base_url via field mask -> generation increments 1 -> 2.
	upd1, err := svc.UpdateExternalExecutor(ctxA, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execA.GetExecutorId(),
		BaseUrl:    proto.String("http://127.0.0.1:8189"),
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"base_url"}},
	})
	if err != nil || upd1.GetExecutor().GetGeneration() != 2 || upd1.GetExecutor().GetBaseUrl() != "http://127.0.0.1:8189" {
		t.Fatalf("UpdateExternalExecutor(base_url): %+v err=%v", upd1, err)
	}

	// clear_credential + bearer_token mutually exclusive.
	if _, err := svc.UpdateExternalExecutor(ctxB, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId:      createB.GetExecutor().GetExecutorId(),
		BearerToken:     proto.String("new-token"),
		ClearCredential: true,
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument on clear_credential+bearer_token, got %v", err)
	}

	// Clear credential on B -> generation increments, has_credential=false, then disable still allowed.
	cleared, err := svc.UpdateExternalExecutor(ctxB, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId:      createB.GetExecutor().GetExecutorId(),
		ClearCredential: true,
	})
	if err != nil || cleared.GetExecutor().GetHasCredential() || cleared.GetExecutor().GetGeneration() != 2 {
		t.Fatalf("clear_credential failed: %+v err=%v", cleared, err)
	}
	disabledB, err := svc.UpdateExternalExecutor(ctxB, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: createB.GetExecutor().GetExecutorId(),
		Status:     runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED,
	})
	if err != nil || disabledB.GetExecutor().GetStatus() != runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED || disabledB.GetExecutor().GetGeneration() != 2 {
		t.Fatalf("disable after clear_credential failed: %+v err=%v", disabledB, err)
	}

	// Delete execA succeeds and subsequent list is empty.
	delResp, err := svc.DeleteExternalExecutor(ctxA, &runtimev1.DeleteExternalExecutorRequest{
		ExecutorId: execA.GetExecutorId(),
	})
	if err != nil || !delResp.GetAck().GetOk() {
		t.Fatalf("DeleteExternalExecutor: %+v err=%v", delResp, err)
	}
	listA2, _ := svc.ListExternalExecutors(ctxA, &runtimev1.ListExternalExecutorsRequest{})
	if len(listA2.GetExecutors()) != 0 {
		t.Fatalf("expected 0 executors after delete, got %d", len(listA2.GetExecutors()))
	}
}

func TestService_ComfyTargetSaveInPlaceUpdateHashAndSafeProjections(t *testing.T) {
	svc := newTestService(t)
	ctx := acctCtx("acct-1")

	execResp, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Studio ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN,
		BaseUrl:     "http://192.168.1.42:8188",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN,
		BearerToken: "lan-secret-token-42",
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()

	// Save new ComfyUI target.
	save1, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         execID,
		DisplayName:        "SDXL T2I",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: sampleComfyWorkflow("initial prompt")},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget(create): %v", err)
	}
	target1 := save1.GetTarget()
	if target1.GetTargetId() == "" || target1.GetContentSha256() == "" {
		t.Fatalf("expected non-empty target_id and content_sha256: %+v", target1)
	}
	if len(target1.GetComfyWorkflow().GetRequiredNodeClasses()) != 3 {
		t.Fatalf("expected 3 extracted required_node_classes, got %v", target1.GetComfyWorkflow().GetRequiredNodeClasses())
	}

	// Update target IN PLACE (same target_id, updated content_sha256, preserved created_at, no revision store).
	save2, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         execID,
		TargetId:           target1.GetTargetId(),
		DisplayName:        "SDXL T2I v2",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: sampleComfyWorkflow("updated prompt")},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget(update): %v", err)
	}
	target2 := save2.GetTarget()
	if target2.GetTargetId() != target1.GetTargetId() {
		t.Fatalf("in-place update changed target_id: %q != %q", target2.GetTargetId(), target1.GetTargetId())
	}
	if target2.GetContentSha256() == target1.GetContentSha256() {
		t.Fatalf("expected content_sha256 to change on template edit")
	}
	if !target2.GetCreatedAt().AsTime().Equal(target1.GetCreatedAt().AsTime()) {
		t.Fatalf("expected created_at preserved across in-place update")
	}

	// ListExternalTargets shows exactly 1 target (updated in place, no revisions!).
	listed, err := svc.ListExternalTargets(ctx, &runtimev1.ListExternalTargetsRequest{ExecutorId: execID})
	if err != nil || len(listed.GetTargets()) != 1 {
		t.Fatalf("expected 1 target after in-place update, got %d (err=%v)", len(listed.GetTargets()), err)
	}

	// Safe consumer projections MUST NEVER expose base_url, raw IP, Bearer token, or raw ComfyUI workflow graph!
	execProjs, err := svc.ListExecutorProjections("acct-1")
	if err != nil || len(execProjs) != 1 {
		t.Fatalf("ListExecutorProjections: %+v err=%v", execProjs, err)
	}
	if strings.Contains(execProjs[0].String(), "192.168.1.42") || strings.Contains(execProjs[0].String(), "lan-secret-token-42") {
		t.Fatalf("executor projection leaked private endpoint or secret: %s", execProjs[0].String())
	}
	// Search by internal IP must NOT match (prevents IP-oracle probing!).
	searchIP, _, err := svc.ListExecutorProjectionsForCapability("acct-1", aicapabilities.ImageGenerate, "192.168.1.42", 10)
	if err != nil || len(searchIP) != 0 {
		t.Fatalf("search by internal IP must return 0 matches, got %d (err=%v)", len(searchIP), err)
	}

	targetProjs, err := svc.ListTargetProjections(ctx, "acct-1", execID, aicapabilities.ImageGenerate)
	if err != nil || len(targetProjs) != 1 {
		t.Fatalf("ListTargetProjections: %+v err=%v", targetProjs, err)
	}
	projText := targetProjs[0].String()
	for _, forbidden := range []string{"192.168.1.42", "lan-secret-token-42", "KSampler", "CLIPTextEncode", "updated prompt"} {
		if strings.Contains(projText, forbidden) {
			t.Fatalf("target projection leaked forbidden private data %q: %s", forbidden, projText)
		}
	}

	// ResolveForExecution resolves active executor + credential + ComfyUI workflow template for services/ai.
	resolved, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", execID, target2.GetTargetId(), "")
	if err != nil {
		t.Fatalf("ResolveForExecution: %v", err)
	}
	if resolved.Endpoint.BaseURL != "http://192.168.1.42:8188" || resolved.Endpoint.BearerToken != "lan-secret-token-42" {
		t.Fatalf("unexpected resolved endpoint: %+v", resolved.Endpoint)
	}
	if resolved.Target == nil || resolved.Target.ContentSHA256 != target2.GetContentSha256() {
		t.Fatalf("unexpected resolved target: %+v", resolved.Target)
	}

	// Effective selection projection reflects disabled state cleanly.
	if _, err := svc.UpdateExternalExecutor(ctx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: execID,
		Status:     runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED,
	}); err != nil {
		t.Fatalf("disable executor: %v", err)
	}
	resProj, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", execID, target2.GetTargetId(), aicapabilities.ImageGenerate)
	if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || len(reasons) == 0 || reasons[0] != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED.String() {
		t.Fatalf("expected BLOCKED(AI_CONNECTOR_DISABLED), got state=%v reasons=%v proj=%+v", state, reasons, resProj)
	}
	if _, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", execID, target2.GetTargetId(), ""); err == nil {
		t.Fatalf("ResolveForExecution on disabled executor must fail")
	}

	// DeleteExternalTarget removes saved target.
	if del, err := svc.DeleteExternalTarget(ctx, &runtimev1.DeleteExternalTargetRequest{
		ExecutorId: execID,
		TargetId:   target2.GetTargetId(),
	}); err != nil || !del.GetAck().GetOk() {
		t.Fatalf("DeleteExternalTarget: %+v err=%v", del, err)
	}
}

func TestService_TestAndDiscoverViaStubEndpointInspector(t *testing.T) {
	ctxLen := uint64(32768)
	embedDim := uint32(768)
	ollamaStub := &stubEndpointInspector{
		kind: externalexec.AdapterOllama,
		health: externalexec.EndpointHealth{
			OK:            true,
			ServerVersion: "0.40.19",
			LatencyMs:     12,
		},
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "qwen3:8b",
				DisplayName:        "qwen3:8b",
				CapabilityContract: aicapabilities.TextGenerate,
				ContentSHA256:      "sha256:abc123",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "qwen3:8b",
					Digest:                "sha256:abc123",
					DeclaredCapabilities:  []string{"completion", "tools"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
				Warnings: []string{"tools capability not yet exposed by ollama dialect"},
			},
			{
				TargetID:           "nomic-embed-text:latest",
				DisplayName:        "nomic-embed-text:latest",
				CapabilityContract: aicapabilities.TextEmbed,
				ContentSHA256:      "sha256:def456",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "nomic-embed-text:latest",
					Digest:                "sha256:def456",
					DeclaredCapabilities:  []string{"embedding"},
					SupportedCapabilities: []string{aicapabilities.TextEmbed},
					EmbeddingDimensions:   &embedDim,
				},
			},
		},
	}

	svc := newTestService(t, ollamaStub)
	ctx := acctCtx("acct-1")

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

	// Saving a ComfyUI workflow target onto an Ollama executor must be rejected!
	if _, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         execID,
		DisplayName:        "Wrong",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: sampleComfyWorkflow("x")},
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("saving comfy target on ollama executor must fail with InvalidArgument, got %v", err)
	}

	// TestExternalExecutor invokes stub inspector and persists last_health.
	testResp, err := svc.TestExternalExecutor(ctx, &runtimev1.TestExternalExecutorRequest{ExecutorId: execID})
	if err != nil {
		t.Fatalf("TestExternalExecutor: %v", err)
	}
	if !testResp.GetHealth().GetOk() || testResp.GetHealth().GetServerVersion() != "0.40.19" {
		t.Fatalf("unexpected health response: %+v", testResp.GetHealth())
	}
	if testResp.GetExecutor().GetLastHealth() == nil || !testResp.GetExecutor().GetLastHealth().GetOk() {
		t.Fatalf("expected persisted LastHealth on executor")
	}

	// DiscoverExternalTargets returns live targets, supports capability filter, caching, and force_refresh.
	disc1, err := svc.DiscoverExternalTargets(ctx, &runtimev1.DiscoverExternalTargetsRequest{
		ExecutorId:         execID,
		CapabilityContract: aicapabilities.TextEmbed,
	})
	if err != nil {
		t.Fatalf("DiscoverExternalTargets: %v", err)
	}
	if len(disc1.GetTargets()) != 1 || disc1.GetTargets()[0].GetTargetId() != "nomic-embed-text:latest" {
		t.Fatalf("unexpected filtered targets: %+v", disc1.GetTargets())
	}
	if len(disc1.GetWarnings()) != 1 {
		t.Fatalf("expected 1 warning, got %v", disc1.GetWarnings())
	}
	if ollamaStub.discoverCalls.Load() != 1 {
		t.Fatalf("expected 1 discover call, got %d", ollamaStub.discoverCalls.Load())
	}

	// Second call hits cache; force_refresh hits inspector again.
	if _, err := svc.DiscoverExternalTargets(ctx, &runtimev1.DiscoverExternalTargetsRequest{ExecutorId: execID}); err != nil {
		t.Fatalf("cached DiscoverExternalTargets: %v", err)
	}
	if ollamaStub.discoverCalls.Load() != 1 {
		t.Fatalf("expected cached call without re-invoking inspector, got %d", ollamaStub.discoverCalls.Load())
	}
	if _, err := svc.DiscoverExternalTargets(ctx, &runtimev1.DiscoverExternalTargetsRequest{ExecutorId: execID, ForceRefresh: true}); err != nil {
		t.Fatalf("force_refresh DiscoverExternalTargets: %v", err)
	}
	if ollamaStub.discoverCalls.Load() != 2 {
		t.Fatalf("expected force_refresh to invoke inspector (2), got %d", ollamaStub.discoverCalls.Load())
	}

	// Safe target projections for Ollama expose model_name, digest (content_sha256), context_length, embedding_dimensions without base_url.
	projs, err := svc.ListTargetProjections(ctx, "acct-1", execID, aicapabilities.TextEmbed)
	if err != nil || len(projs) != 1 {
		t.Fatalf("ListTargetProjections(ollama): %+v err=%v", projs, err)
	}
	if projs[0].GetModelName() != "nomic-embed-text:latest" || projs[0].GetEmbeddingDimensions() != 768 || projs[0].GetContentSha256() != "sha256:def456" {
		t.Fatalf("unexpected ollama target projection: %+v", projs[0])
	}
	if strings.Contains(projs[0].String(), "127.0.0.1") {
		t.Fatalf("ollama target projection leaked base_url IP: %s", projs[0].String())
	}

	// ResolveForExecution resolves live Ollama model + digest.
	resolved, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", execID, "qwen3:8b", "")
	if err != nil {
		t.Fatalf("ResolveForExecution(ollama): %v", err)
	}
	if resolved.Discovered == nil || resolved.Discovered.OllamaModel.Digest != "sha256:abc123" {
		t.Fatalf("unexpected resolved ollama target: %+v", resolved.Discovered)
	}
}

func assertValidExternalResourceProjection(t *testing.T, proj *runtimev1.AIConfigExternalResourceProjection) {
	t.Helper()
	if proj == nil {
		t.Fatalf("expected non-nil AIConfigExternalResourceProjection")
	}
	exec := proj.GetExecutor()
	target := proj.GetTarget()
	if exec == nil || target == nil {
		t.Fatalf("both executor and target must be non-nil: %+v", proj)
	}
	if strings.TrimSpace(exec.GetExecutorRef()) == "" || strings.TrimSpace(exec.GetDisplayName()) == "" {
		t.Fatalf("executor missing required text fields: %+v", exec)
	}
	if exec.GetAdapterKind() == runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_UNSPECIFIED ||
		exec.GetLocality() == runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_UNSPECIFIED {
		t.Fatalf("executor has UNSPECIFIED adapter_kind or locality: %+v", exec)
	}
	if exec.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY &&
		exec.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
		t.Fatalf("executor state must be READY or BLOCKED, got %v", exec.GetState())
	}
	if strings.TrimSpace(target.GetExecutorRef()) == "" ||
		strings.TrimSpace(target.GetTargetRef()) == "" ||
		strings.TrimSpace(target.GetDisplayName()) == "" ||
		strings.TrimSpace(target.GetCapabilityContract()) == "" {
		t.Fatalf("target missing required text fields: %+v", target)
	}
	if target.GetAdapterKind() == runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_UNSPECIFIED ||
		target.GetLocality() == runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_UNSPECIFIED {
		t.Fatalf("target has UNSPECIFIED adapter_kind or locality: %+v", target)
	}
	if target.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY &&
		target.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
		t.Fatalf("target state must be READY or BLOCKED, got %v", target.GetState())
	}
	if target.ContextLength != nil && (*target.ContextLength == 0 || *target.ContextLength > maxSafeJSIntegerU64) {
		t.Fatalf("invalid context_length: %d", *target.ContextLength)
	}
	if target.EmbeddingDimensions != nil && *target.EmbeddingDimensions == 0 {
		t.Fatalf("invalid embedding_dimensions: %d", *target.EmbeddingDimensions)
	}
}

func TestService_ProjectEffectiveSelectionStrictWireInvariants(t *testing.T) {
	ollamaStub := &stubEndpointInspector{
		kind: externalexec.AdapterOllama,
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "qwen3:8b",
				DisplayName:        "", // Empty display name must fall back to TargetID/ModelName.
				CapabilityContract: aicapabilities.TextGenerate,
				ContentSHA256:      "sha256:abc",
				OllamaModel:        &externalexec.OllamaTargetMetadata{ModelName: "qwen3:8b", Digest: "sha256:abc"},
			},
		},
	}
	svc := newTestService(t, ollamaStub)
	ctx := acctCtx("acct-1")

	// 1. Missing executor -> nil resource + MISSING.
	if res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", "missing-exec", "t1", aicapabilities.ImageGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING || len(reasons) != 1 || reasons[0] != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND.String() {
		t.Fatalf("missing executor: res=%v state=%v reasons=%v", res, state, reasons)
	}

	// 2. Store error (empty stateRoot) -> nil resource + UNAVAILABLE.
	brokenSvc := New(nil, NewStoreWithMemorySecrets(""), nil, auditlog.New(16))
	if res, state, reasons := brokenSvc.ProjectEffectiveSelection(ctx, "acct-1", "exec-1", "t1", aicapabilities.ImageGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE || len(reasons) == 0 {
		t.Fatalf("store error: res=%v state=%v reasons=%v", res, state, reasons)
	}

	// Create ComfyUI executor + target.
	comfyExec, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Local Comfy",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     "http://127.0.0.1:8188",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(comfy): %v", err)
	}
	comfyID := comfyExec.GetExecutor().GetExecutorId()
	savedTarget, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         comfyID,
		DisplayName:        "T2I",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: sampleComfyWorkflow("hi")},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget: %v", err)
	}
	targetID := savedTarget.GetTarget().GetTargetId()

	// 3. Unsupported capability on ComfyUI -> nil resource + BLOCKED.
	if res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", comfyID, targetID, aicapabilities.TextGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || len(reasons) == 0 {
		t.Fatalf("unsupported capability: res=%v state=%v reasons=%v", res, state, reasons)
	}

	// 4. Missing ComfyUI target -> nil resource + MISSING.
	if res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", comfyID, "missing-target", aicapabilities.ImageGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING || len(reasons) != 1 || reasons[0] != runtimev1.ReasonCode_AI_MODEL_NOT_FOUND.String() {
		t.Fatalf("missing target: res=%v state=%v reasons=%v", res, state, reasons)
	}

	// 5. ComfyUI target capability mismatch -> nil resource + BLOCKED.
	if res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", comfyID, targetID, aicapabilities.VideoGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || len(reasons) == 0 {
		t.Fatalf("capability mismatch: res=%v state=%v reasons=%v", res, state, reasons)
	}

	// 6. Active ComfyUI + valid target -> complete non-nil READY projection.
	res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", comfyID, targetID, aicapabilities.ImageGenerate)
	assertValidExternalResourceProjection(t, res)
	if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || len(reasons) != 0 {
		t.Fatalf("active comfy: state=%v reasons=%v", state, reasons)
	}

	// Create Ollama executor.
	ollamaExec, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Local Ollama",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     "http://127.0.0.1:11434",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(ollama): %v", err)
	}
	ollamaID := ollamaExec.GetExecutor().GetExecutorId()

	// 7. Active Ollama discovered model with empty DisplayName -> fallback to TargetID, complete READY projection.
	res, state, _ = svc.ProjectEffectiveSelection(ctx, "acct-1", ollamaID, "qwen3:8b", aicapabilities.TextGenerate)
	assertValidExternalResourceProjection(t, res)
	if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || res.GetTarget().GetDisplayName() != "qwen3:8b" {
		t.Fatalf("ollama ready fallback: state=%v target=%+v", state, res.GetTarget())
	}

	// 8. Missing Ollama model -> nil resource + MISSING.
	if res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", ollamaID, "nonexistent:latest", aicapabilities.TextGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING || len(reasons) != 1 || reasons[0] != runtimev1.ReasonCode_AI_MODEL_NOT_FOUND.String() {
		t.Fatalf("missing ollama model: res=%v state=%v reasons=%v", res, state, reasons)
	}

	// 9. Ollama discovery failure -> nil resource + UNAVAILABLE.
	ollamaStub.discoverErr = errors.New("connection refused")
	svc.invalidateDiscoveryCache(ollamaID)
	if res, state, reasons := svc.ProjectEffectiveSelection(ctx, "acct-1", ollamaID, "qwen3:8b", aicapabilities.TextGenerate); res != nil || state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE || len(reasons) == 0 {
		t.Fatalf("ollama discovery error: res=%v state=%v reasons=%v", res, state, reasons)
	}
	ollamaStub.discoverErr = nil

	// 10. Disabled Ollama executor -> complete non-nil BLOCKED projection (both Executor and Target BLOCKED).
	if _, err := svc.UpdateExternalExecutor(ctx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: ollamaID,
		Status:     runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED,
	}); err != nil {
		t.Fatalf("disable ollama: %v", err)
	}
	res, state, reasons = svc.ProjectEffectiveSelection(ctx, "acct-1", ollamaID, "qwen3:8b", aicapabilities.TextGenerate)
	assertValidExternalResourceProjection(t, res)
	if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || len(reasons) != 1 || reasons[0] != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED.String() {
		t.Fatalf("disabled ollama: state=%v reasons=%v", state, reasons)
	}
}

func TestService_ResolveForCapabilityExecutionDisambiguatesMultiCapabilityOllama(t *testing.T) {
	ctxLen := uint64(16384)
	embedDim := uint32(1024)
	ollamaStub := &stubEndpointInspector{
		kind: externalexec.AdapterOllama,
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "dual-model:latest",
				DisplayName:        "dual-model:latest",
				CapabilityContract: aicapabilities.TextGenerate,
				ContentSHA256:      "sha256:dual-gen",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:     "dual-model:latest",
					Digest:        "sha256:dual-gen",
					ContextLength: &ctxLen,
				},
			},
			{
				TargetID:           "dual-model:latest",
				DisplayName:        "dual-model:latest",
				CapabilityContract: aicapabilities.TextEmbed,
				ContentSHA256:      "sha256:dual-embed",
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:           "dual-model:latest",
					Digest:              "sha256:dual-embed",
					EmbeddingDimensions: &embedDim,
				},
			},
			{
				TargetID:           "chat-only:latest",
				DisplayName:        "chat-only:latest",
				CapabilityContract: aicapabilities.TextGenerate,
				ContentSHA256:      "sha256:chat-only",
				OllamaModel:        &externalexec.OllamaTargetMetadata{ModelName: "chat-only:latest", Digest: "sha256:chat-only"},
			},
		},
	}
	svc := newTestService(t, ollamaStub)
	ctx := acctCtx("acct-1")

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

	// Selecting text.generate returns the text.generate row.
	genResolved, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", execID, "dual-model:latest", aicapabilities.TextGenerate)
	if err != nil {
		t.Fatalf("ResolveForCapabilityExecution(text.generate): %v", err)
	}
	if genResolved.Discovered.CapabilityContract != aicapabilities.TextGenerate || genResolved.Discovered.OllamaModel.ContextLength == nil || *genResolved.Discovered.OllamaModel.ContextLength != 16384 {
		t.Fatalf("expected text.generate row, got %+v", genResolved.Discovered)
	}

	// Selecting text.embed returns the text.embed row (NOT the first text.generate match!).
	embedResolved, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", execID, "dual-model:latest", aicapabilities.TextEmbed)
	if err != nil {
		t.Fatalf("ResolveForCapabilityExecution(text.embed): %v", err)
	}
	if embedResolved.Discovered.CapabilityContract != aicapabilities.TextEmbed || embedResolved.Discovered.OllamaModel.EmbeddingDimensions == nil || *embedResolved.Discovered.OllamaModel.EmbeddingDimensions != 1024 {
		t.Fatalf("expected text.embed row, got %+v", embedResolved.Discovered)
	}

	// Requesting text.embed on a chat-only model fails with NotFound (AI_MODEL_NOT_FOUND).
	if _, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", execID, "chat-only:latest", aicapabilities.TextEmbed); status.Code(err) != codes.NotFound {
		t.Fatalf("expected NotFound for chat-only model under text.embed, got %v", err)
	}

	// ComfyUI capability mismatch fails with InvalidArgument (AI_CONFIG_INVALID).
	comfyResp, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Local Comfy",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     "http://127.0.0.1:8188",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor(comfy): %v", err)
	}
	comfyID := comfyResp.GetExecutor().GetExecutorId()
	tResp, err := svc.SaveExternalTarget(ctx, &runtimev1.SaveExternalTargetRequest{
		ExecutorId:         comfyID,
		DisplayName:        "T2I",
		CapabilityContract: aicapabilities.ImageGenerate,
		Spec:               &runtimev1.SaveExternalTargetRequest_ComfyWorkflow{ComfyWorkflow: sampleComfyWorkflow("x")},
	})
	if err != nil {
		t.Fatalf("SaveExternalTarget: %v", err)
	}
	if _, err := svc.ResolveForCapabilityExecution(ctx, "acct-1", comfyID, tResp.GetTarget().GetTargetId(), aicapabilities.VideoGenerate); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument on comfy capability mismatch, got %v", err)
	}
}

type failingDNSResolver struct {
	calls atomic.Int32
}

func (r *failingDNSResolver) LookupHost(_ context.Context, host string) ([]string, error) {
	r.calls.Add(1)
	return nil, errors.New("offline: DNS unavailable for " + host)
}

func TestService_CreateAndUpdateExternalExecutorOfflineWithoutDNS(t *testing.T) {
	store := NewStoreWithMemorySecrets(t.TempDir())
	reg := externalexec.NewRegistry()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	offlineDNS := &failingDNSResolver{}
	svc := New(logger, store, reg, auditlog.New(256), WithHostResolver(offlineDNS))
	ctx := acctCtx("acct-offline")

	// 1. Offline CreateExternalExecutor succeeds for LAN Tailscale/DNS and Cloud hostnames without invoking DNS.
	lanResp, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Offline Tailscale Comfy",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN,
		BaseUrl:     "http://gpu-box.tailnet.ts.net:8188/",
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("offline LAN create failed: %v", err)
	}
	if lanResp.GetExecutor().GetBaseUrl() != "http://gpu-box.tailnet.ts.net:8188" ||
		lanResp.GetExecutor().GetLocality() != runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN {
		t.Fatalf("unexpected LAN executor: %+v", lanResp.GetExecutor())
	}

	// 2. Offline UpdateExternalExecutor updates base_url and locality to cloud without invoking DNS.
	updResp, err := svc.UpdateExternalExecutor(ctx, &runtimev1.UpdateExternalExecutorRequest{
		ExecutorId: lanResp.GetExecutor().GetExecutorId(),
		Locality:   runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD.Enum(),
		BaseUrl:    proto.String("https://offline-cloud.comfy.example/"),
	})
	if err != nil {
		t.Fatalf("offline cloud update failed: %v", err)
	}
	if updResp.GetExecutor().GetBaseUrl() != "https://offline-cloud.comfy.example" ||
		updResp.GetExecutor().GetLocality() != runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD {
		t.Fatalf("unexpected updated executor: %+v", updResp.GetExecutor())
	}

	if offlineDNS.calls.Load() != 0 {
		t.Fatalf("expected zero live DNS probes during offline create/update, got %d", offlineDNS.calls.Load())
	}

	// 3. Offline create still enforces scheme, metadata hostname, and literal IP locality policy.
	for _, bad := range []struct {
		locality runtimev1.ExternalExecutorLocality
		baseURL  string
	}{
		{runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD, "http://insecure-cloud.example"},
		{runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD, "https://metadata.google.internal"},
		{runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN, "http://169.254.169.254"},
		{runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN, "http://[fd00:ec2::254]:8188"},
		{runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST, "http://192.168.1.50:8188"},
	} {
		if _, err := svc.CreateExternalExecutor(ctx, &runtimev1.CreateExternalExecutorRequest{
			DisplayName: "Bad Offline",
			AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
			Locality:    bad.locality,
			BaseUrl:     bad.baseURL,
			AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
		}); err == nil {
			t.Fatalf("expected offline policy rejection for (%v, %s)", bad.locality, bad.baseURL)
		}
	}
	if offlineDNS.calls.Load() != 0 {
		t.Fatalf("expected zero DNS calls on offline rejections, got %d", offlineDNS.calls.Load())
	}
}
