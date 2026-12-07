package grpcserver

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	localservice "github.com/nimiplatform/nimi/runtime/internal/services/localservice"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
)

type countingAuditBackend struct {
	inner   auditlog.Backend
	writeTx atomic.Int64
}

func (b *countingAuditBackend) DB() *sql.DB {
	return b.inner.DB()
}

func (b *countingAuditBackend) WriteTx(ctx context.Context, fn func(*sql.Tx) error) error {
	b.writeTx.Add(1)
	return b.inner.WriteTx(ctx, fn)
}

func openCountingDurableAuditStore(t *testing.T, maxEvents int, maxUsage int) (*countingAuditBackend, *auditlog.Store) {
	t.Helper()
	statePath := filepath.Join(t.TempDir(), "local-state.json")
	rawBackend, err := runtimepersistence.Open(nil, statePath)
	if err != nil {
		t.Fatalf("open Runtime persistence: %v", err)
	}
	t.Cleanup(func() { _ = rawBackend.Close() })

	backend := &countingAuditBackend{inner: rawBackend}
	store, err := auditlog.Open(backend, nil, maxEvents, maxUsage)
	if err != nil {
		t.Fatalf("open durable audit store: %v", err)
	}
	// Reset counter after Open's startup retention reconciliation so assertions
	// measure interceptor traffic directly.
	backend.writeTx.Store(0)
	return backend, store
}

func countDurableAuditRows(t *testing.T, db *sql.DB) int {
	t.Helper()
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM runtime_audit_event`).Scan(&count); err != nil {
		t.Fatalf("count runtime_audit_event rows: %v", err)
	}
	return count
}

func TestLightweightReadAllowlistInvariantsAndFailClosedClassification(t *testing.T) {
	productControlRoot := filepath.Join(t.TempDir(), ".nimi")
	cfg := config.Config{
		GRPCAddr:             "127.0.0.1:0",
		HTTPAddr:             "127.0.0.1:0",
		ShutdownTimeout:      2 * time.Second,
		LocalStatePath:       filepath.Join(productControlRoot, "runtime", "local-state.json"),
		AuditRingBufferSize:  64,
		UsageStatsBufferSize: 64,
		IdempotencyCapacity:  32,
	}
	server, err := newServer(cfg, health.NewState(), slog.New(slog.NewTextHandler(io.Discard, nil)), "test", nil, productControlRoot, localservice.ProductControlDataRootSecurityBinding{})
	if err != nil {
		t.Fatalf("construct public server for service inventory verification: %v", err)
	}
	t.Cleanup(func() { _ = server.Stop(context.Background()) })

	protectedSrv, _ := newProtectedAuditServerForTest(
		t,
		t.TempDir(),
		filepath.Join(t.TempDir(), ".nimi"),
		filepath.Join(t.TempDir(), "local-development.db"),
		&capturedPeerRejections{},
	)
	t.Cleanup(func() { _ = protectedSrv.Stop(context.Background()) })

	registeredUnary := make(map[string]bool)
	registeredStream := make(map[string]bool)
	collect := func(gs *grpc.Server) {
		if gs == nil {
			return
		}
		for serviceName, serviceInfo := range gs.GetServiceInfo() {
			for _, method := range serviceInfo.Methods {
				fullMethod := "/" + serviceName + "/" + method.Name
				if method.IsClientStream || method.IsServerStream {
					registeredStream[fullMethod] = true
				} else {
					registeredUnary[fullMethod] = true
				}
			}
		}
	}
	collect(server.grpcServer)
	collect(protectedSrv.grpcServer)
	collect(protectedSrv.protectedServer)
	collect(protectedSrv.localAppServer)

	// Exhaustive set of every registered mutation, AI/tool execution, and
	// auth/session action across ALL services — explicitly including all
	// mutation RPCs in AgentSessionService, RuntimeAppActivityService,
	// RuntimeAppPackageService, and RuntimeRealmRealtimeService that are NOT in
	// isWriteMethod(m). Every one MUST stay durably audited on success & failure.
	expectedDurableMutations := map[string]bool{
		// RuntimeAccountService
		"/nimi.runtime.v1.RuntimeAccountService/PreparePrimaryRuntime":       true,
		"/nimi.runtime.v1.RuntimeAccountService/BeginLogin":                  true,
		"/nimi.runtime.v1.RuntimeAccountService/CompleteLogin":               true,
		"/nimi.runtime.v1.RuntimeAccountService/RequestPresenceVerification": true,
		"/nimi.runtime.v1.RuntimeAccountService/InvokeRealmUnary":            true,
		"/nimi.runtime.v1.RuntimeAccountService/Logout":                      true,
		"/nimi.runtime.v1.RuntimeAccountService/SwitchAccount":               true,

		// RuntimeAgentService
		"/nimi.runtime.v1.RuntimeAgentService/MaterializeRealmSource":                   true,
		"/nimi.runtime.v1.RuntimeAgentService/TerminateAgent":                           true,
		"/nimi.runtime.v1.RuntimeAgentService/ConnectLocalAppCharacterSource":           true,
		"/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentUtopiaSettings":        true,
		"/nimi.runtime.v1.RuntimeAgentService/RevalidateLocalAppAvatarHostTarget":       true,
		"/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppConversation":                 true,
		"/nimi.runtime.v1.RuntimeAgentService/SendLocalAppConversationTurn":             true,
		"/nimi.runtime.v1.RuntimeAgentService/StartLocalAppAgentWork":                   true,
		"/nimi.runtime.v1.RuntimeAgentService/SubmitLocalAppAgentWorkToolResult":        true,
		"/nimi.runtime.v1.RuntimeAgentService/CancelLocalAppAgentWork":                  true,
		"/nimi.runtime.v1.RuntimeAgentService/UploadLocalAppConversationAttachment":     true,
		"/nimi.runtime.v1.RuntimeAgentService/TranscribeLocalAppConversationVoice":      true,
		"/nimi.runtime.v1.RuntimeAgentService/RenderLocalAppConversationVoice":          true,
		"/nimi.runtime.v1.RuntimeAgentService/InterruptLocalAppConversationTurn":        true,
		"/nimi.runtime.v1.RuntimeAgentService/CancelLocalAppConversationFollowUp":       true,
		"/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppAgentRealtime":                true,
		"/nimi.runtime.v1.RuntimeAgentService/AppendLocalAppAgentRealtimeInput":         true,
		"/nimi.runtime.v1.RuntimeAgentService/InterruptLocalAppAgentRealtimeOutput":     true,
		"/nimi.runtime.v1.RuntimeAgentService/CloseLocalAppAgentRealtime":               true,
		"/nimi.runtime.v1.RuntimeAgentService/OpenConversationAnchor":                   true,
		"/nimi.runtime.v1.RuntimeAgentService/UpdateAgentState":                         true,
		"/nimi.runtime.v1.RuntimeAgentService/SetAgentPresentationProfile":              true,
		"/nimi.runtime.v1.RuntimeAgentService/EnableAutonomy":                           true,
		"/nimi.runtime.v1.RuntimeAgentService/DisableAutonomy":                          true,
		"/nimi.runtime.v1.RuntimeAgentService/SetAutonomyConfig":                        true,
		"/nimi.runtime.v1.RuntimeAgentService/SubmitDelegatedApprovalDecision":          true,
		"/nimi.runtime.v1.RuntimeAgentService/TranscribeAgentVoiceInput":                true,
		"/nimi.runtime.v1.RuntimeAgentService/OverwriteSharedLocalAgentAIConfig":        true,
		"/nimi.runtime.v1.RuntimeAgentService/ApplySharedLocalAgentAIProfile":           true,
		"/nimi.runtime.v1.RuntimeAgentService/ImportPortableAIProfile":                  true,
		"/nimi.runtime.v1.RuntimeAgentService/DeletePortableAIProfile":                  true,
		"/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentConversationContext":   true,
		"/nimi.runtime.v1.RuntimeAgentService/OverwriteLocalAppSharedLocalAgentAIConfig": true,
		"/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentAutonomy":              true,
		"/nimi.runtime.v1.RuntimeAgentService/CommitLocalAppAgentPresentation":          true,
		"/nimi.runtime.v1.RuntimeAgentService/CorrectLocalAppAgentMemory":               true,
		"/nimi.runtime.v1.RuntimeAgentService/ForgetLocalAppAgentMemory":                true,
		"/nimi.runtime.v1.RuntimeAgentService/SetLocalAppAgentMemoryEnabled":            true,
		"/nimi.runtime.v1.RuntimeAgentService/DeleteAllLocalAppAgentMemory":             true,

		// AgentSessionService (mutations NOT in isWriteMethod!)
		"/nimi.runtime.v1.AgentSessionService/RouteAndSubmitInput":         true,
		"/nimi.runtime.v1.AgentSessionService/SplitOrRedirectInput":        true,
		"/nimi.runtime.v1.AgentSessionService/UpdateSession":               true,
		"/nimi.runtime.v1.AgentSessionService/DeleteSession":               true,
		"/nimi.runtime.v1.AgentSessionService/StopBrainSessionTurn":        true,
		"/nimi.runtime.v1.AgentSessionService/RegisterBodyCarrier":         true,
		"/nimi.runtime.v1.AgentSessionService/UnregisterBodyCarrier":       true,
		"/nimi.runtime.v1.AgentSessionService/AckBodyOutbox":               true,
		"/nimi.runtime.v1.AgentSessionService/AuthorizeBodySideEffect":     true,
		"/nimi.runtime.v1.AgentSessionService/ReportBodySessionProjection": true,
		"/nimi.runtime.v1.AgentSessionService/CreateAlarm":                 true,
		"/nimi.runtime.v1.AgentSessionService/UpdateAlarm":                 true,
		"/nimi.runtime.v1.AgentSessionService/DeleteAlarm":                 true,
		"/nimi.runtime.v1.AgentSessionService/StreamLocalAgentBodyStep":    true,

		// RuntimeAiService / Realtime / VideoSession
		"/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig":          true,
		"/nimi.runtime.v1.RuntimeAiService/GenerateLocalAppTextCandidate": true,
		"/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario":       true,
		"/nimi.runtime.v1.RuntimeAiService/SubmitLocalAppScenarioJob":     true,
		"/nimi.runtime.v1.RuntimeAiService/CancelLocalAppScenarioJob":     true,
		"/nimi.runtime.v1.RuntimeAiService/UploadLocalAppArtifact":        true,
		"/nimi.runtime.v1.RuntimeAiService/DeleteLocalAppVoiceAsset":      true,
		"/nimi.runtime.v1.RuntimeAiService/ExecuteScenario":               true,
		"/nimi.runtime.v1.RuntimeAiService/SubmitScenarioJob":             true,
		"/nimi.runtime.v1.RuntimeAiService/CancelScenarioJob":             true,
		"/nimi.runtime.v1.RuntimeAiService/DeleteVoiceAsset":              true,
		"/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn":        true,
		"/nimi.runtime.v1.RuntimeAiService/StreamScenario":                true,
		"/nimi.runtime.v1.RuntimeAiService/UploadArtifact":                true,
		"/nimi.runtime.v1.RuntimeAiRealtimeService/OpenRealtimeSession":   true,
		"/nimi.runtime.v1.RuntimeAiRealtimeService/AppendRealtimeInput":   true,
		"/nimi.runtime.v1.RuntimeAiRealtimeService/SubmitRealtimeOwnerControl": true,
		"/nimi.runtime.v1.RuntimeAiRealtimeService/InterruptRealtimeOutput":    true,
		"/nimi.runtime.v1.RuntimeAiRealtimeService/CloseRealtimeSession":       true,
		"/nimi.runtime.v1.RuntimeAiVideoSessionService/OpenVideoSession":       true,
		"/nimi.runtime.v1.RuntimeAiVideoSessionService/SubmitVideoSessionFrame": true,
		"/nimi.runtime.v1.RuntimeAiVideoSessionService/CloseVideoSession":      true,

		// RuntimeAppActivityService (mutations NOT in isWriteMethod!)
		"/nimi.runtime.v1.RuntimeAppActivityService/PutAppActivity":                 true,
		"/nimi.runtime.v1.RuntimeAppActivityService/MarkAppActivityRead":            true,
		"/nimi.runtime.v1.RuntimeAppActivityService/CompleteAppActivityOpenRequest": true,
		"/nimi.runtime.v1.RuntimeAppActivityService/ResolveAppActivityOpenLaunch":   true,
		"/nimi.runtime.v1.RuntimeAppActivityService/OpenAppActivity":                true,

		// RuntimeAppPackageService (mutations NOT in isWriteMethod!)
		"/nimi.runtime.v1.RuntimeAppPackageService/PrepareLocalAppPackage":      true,
		"/nimi.runtime.v1.RuntimeAppPackageService/DiscardLocalAppPackage":      true,
		"/nimi.runtime.v1.RuntimeAppPackageService/StartLocalAppPackageInstall": true,
		"/nimi.runtime.v1.RuntimeAppPackageService/StartLocalAppPackageUpdate":  true,
		"/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageInstall":      true,
		"/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageRepair":       true,
		"/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageUpdate":       true,
		"/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageUninstall":    true,
		"/nimi.runtime.v1.RuntimeAppPackageService/CancelAppPackageJob":         true,
		"/nimi.runtime.v1.RuntimeAppPackageService/PauseAppPackageJob":          true,
		"/nimi.runtime.v1.RuntimeAppPackageService/ResumeAppPackageJob":         true,
		"/nimi.runtime.v1.RuntimeAppPackageService/ReorderAppPackageJob":        true,

		// RuntimeAppService
		"/nimi.runtime.v1.RuntimeAppService/SendAppMessage":              true,
		"/nimi.runtime.v1.RuntimeAppService/WriteLocalAppStorageJson":    true,
		"/nimi.runtime.v1.RuntimeAppService/RemoveLocalAppStorageJson":   true,
		"/nimi.runtime.v1.RuntimeAppService/RemoveLocalAppAsset":         true,
		"/nimi.runtime.v1.RuntimeAppService/MoveLocalAppAsset":           true,
		"/nimi.runtime.v1.RuntimeAppService/AdoptLocalAppArtifact":       true,
		"/nimi.runtime.v1.RuntimeAppService/PrepareLocalAppLaunch":       true,
		"/nimi.runtime.v1.RuntimeAppService/PrepareInstalledAppLaunch":   true,
		"/nimi.runtime.v1.RuntimeAppService/BindLocalAppProcess":         true,
		"/nimi.runtime.v1.RuntimeAppService/EndInstalledAppRun":          true,
		"/nimi.runtime.v1.RuntimeAppService/CompleteAppPackageUninstall": true,
		"/nimi.runtime.v1.RuntimeAppService/RebindLocalAppProcess":       true,
		"/nimi.runtime.v1.RuntimeAppService/WriteLocalAppAsset":          true,

		// RuntimeArtifactService
		"/nimi.runtime.v1.RuntimeArtifactService/CleanupGeneratedVoiceArtifacts": true,
		"/nimi.runtime.v1.RuntimeArtifactService/PutArtifact":                    true,

		// RuntimeAuthService
		"/nimi.runtime.v1.RuntimeAuthService/OpenDesktopSession":             true,
		"/nimi.runtime.v1.RuntimeAuthService/OpenLocalAppSession":            true,
		"/nimi.runtime.v1.RuntimeAuthService/RenewLocalAppSession":           true,
		"/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession":          true,
		"/nimi.runtime.v1.RuntimeAuthService/WaitLocalAppSessionEnd":         true,
		"/nimi.runtime.v1.RuntimeAuthService/RegisterExternalPrincipal":      true,
		"/nimi.runtime.v1.RuntimeAuthService/OpenExternalPrincipalSession":   true,
		"/nimi.runtime.v1.RuntimeAuthService/RevokeExternalPrincipalSession": true,

		// RuntimeConnectorService
		"/nimi.runtime.v1.RuntimeConnectorService/CreateConnector":           true,
		"/nimi.runtime.v1.RuntimeConnectorService/UpdateConnector":           true,
		"/nimi.runtime.v1.RuntimeConnectorService/DeleteConnector":           true,
		"/nimi.runtime.v1.RuntimeConnectorService/TestConnector":             true,

		// RuntimeDevelopmentService
		"/nimi.runtime.v1.RuntimeDevelopmentService/SetDeveloperMode":                 true,
		"/nimi.runtime.v1.RuntimeDevelopmentService/RegisterLocalDevelopmentProject":  true,
		"/nimi.runtime.v1.RuntimeDevelopmentService/RemoveLocalDevelopmentRegistration": true,
		"/nimi.runtime.v1.RuntimeDevelopmentService/EndLocalDevelopmentRun":           true,
		"/nimi.runtime.v1.RuntimeDevelopmentService/ConnectLocalDevelopmentWebPeer":   true,
		"/nimi.runtime.v1.RuntimeDevelopmentService/DisconnectLocalDevelopmentWebPeers": true,

		// RuntimeExternalAgentService
		"/nimi.runtime.v1.RuntimeExternalAgentService/IssueExternalAgentToken":  true,
		"/nimi.runtime.v1.RuntimeExternalAgentService/RevokeExternalAgentToken": true,

		// RuntimeExternalExecutorService
		"/nimi.runtime.v1.RuntimeExternalExecutorService/CreateExternalExecutor":  true,
		"/nimi.runtime.v1.RuntimeExternalExecutorService/UpdateExternalExecutor":  true,
		"/nimi.runtime.v1.RuntimeExternalExecutorService/DeleteExternalExecutor":  true,
		"/nimi.runtime.v1.RuntimeExternalExecutorService/TestExternalExecutor":    true,
		"/nimi.runtime.v1.RuntimeExternalExecutorService/DiscoverExternalTargets": true,
		"/nimi.runtime.v1.RuntimeExternalExecutorService/SaveExternalTarget":      true,
		"/nimi.runtime.v1.RuntimeExternalExecutorService/DeleteExternalTarget":    true,

		// RuntimeIntegrationService
		"/nimi.runtime.v1.RuntimeIntegrationService/InvokeIntegrationCall":            true,
		"/nimi.runtime.v1.RuntimeIntegrationService/CancelIntegrationCall":            true,
		"/nimi.runtime.v1.RuntimeIntegrationService/RegisterIntegrationProvider":      true,
		"/nimi.runtime.v1.RuntimeIntegrationService/UnregisterIntegrationProvider":    true,
		"/nimi.runtime.v1.RuntimeIntegrationService/PollIntegrationProvider":          true,
		"/nimi.runtime.v1.RuntimeIntegrationService/CompleteIntegrationProvider":      true,
		"/nimi.runtime.v1.RuntimeIntegrationService/PutIntegrationConnection":         true,
		"/nimi.runtime.v1.RuntimeIntegrationService/RemoveIntegrationConnection":      true,
		"/nimi.runtime.v1.RuntimeIntegrationService/SetIntegrationPermission":         true,
		"/nimi.runtime.v1.RuntimeIntegrationService/StartIntegrationConnectionSetup":  true,
		"/nimi.runtime.v1.RuntimeIntegrationService/SubmitIntegrationConnectionSetup": true,
		"/nimi.runtime.v1.RuntimeIntegrationService/CancelIntegrationConnectionSetup": true,

		// RuntimeLocalService
		"/nimi.runtime.v1.RuntimeLocalService/PrepareLoadout":                        true,
		"/nimi.runtime.v1.RuntimeLocalService/CommitLoadout":                         true,
		"/nimi.runtime.v1.RuntimeLocalService/UpdateLoadout":                         true,
		"/nimi.runtime.v1.RuntimeLocalService/SelectLoadout":                         true,
		"/nimi.runtime.v1.RuntimeLocalService/DeleteLoadout":                         true,
		"/nimi.runtime.v1.RuntimeLocalService/ImportModelAsset":                      true,
		"/nimi.runtime.v1.RuntimeLocalService/RemoveModelAsset":                      true,
		"/nimi.runtime.v1.RuntimeLocalService/InstallModelFromPlan":                  true,
		"/nimi.runtime.v1.RuntimeLocalService/PauseLocalTransfer":                    true,
		"/nimi.runtime.v1.RuntimeLocalService/ResumeLocalTransfer":                   true,
		"/nimi.runtime.v1.RuntimeLocalService/CancelLocalTransfer":                   true,
		"/nimi.runtime.v1.RuntimeLocalService/ApplyLocalEnvironmentPlan":             true,
		"/nimi.runtime.v1.RuntimeLocalService/ResolveLocalEnvironmentActivationGate": true,
		"/nimi.runtime.v1.RuntimeLocalService/StartLocalEnvironmentDependencyJob":    true,
		"/nimi.runtime.v1.RuntimeLocalService/CancelLocalEnvironmentDependencyJob":   true,
		"/nimi.runtime.v1.RuntimeLocalService/RetryLocalEnvironmentDependencyJob":    true,
		"/nimi.runtime.v1.RuntimeLocalService/RepairLocalEnvironmentDependency":      true,
		"/nimi.runtime.v1.RuntimeLocalService/EnsureProductControlRecordCreated":     true,
		"/nimi.runtime.v1.RuntimeLocalService/SelectProductControlDataRoot":          true,
		"/nimi.runtime.v1.RuntimeLocalService/InitializeProductControlRootActivation": true,
		"/nimi.runtime.v1.RuntimeLocalService/ReplaceProductControlDataRoot":         true,
		"/nimi.runtime.v1.RuntimeLocalService/StartProductControlCheckSync":          true,
		"/nimi.runtime.v1.RuntimeLocalService/AdmitProductControlReadyForUse":        true,
		"/nimi.runtime.v1.RuntimeLocalService/AppendInferenceAudit":                  true,
		"/nimi.runtime.v1.RuntimeLocalService/AppendRuntimeAudit":                    true,
		"/nimi.runtime.v1.RuntimeLocalService/ImportSelectedModelFile":               true,

		// RuntimeRealmRealtimeService (mutations NOT in isWriteMethod!)
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/OpenRealmRealtimeChannel":       true,
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/AckRealmRealtimeEvents":         true,
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeSubscription": true,
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeChannel":      true,

		// RuntimeRemoteAccessService
		"/nimi.runtime.v1.RuntimeRemoteAccessService/DisconnectRemoteConnection": true,
		"/nimi.runtime.v1.RuntimeRemoteAccessService/SetRemoteAccessEnabled":     true,
		"/nimi.runtime.v1.RuntimeRemoteAccessService/ConfirmRemoteSource":        true,
		"/nimi.runtime.v1.RuntimeRemoteAccessService/RejectRemoteSource":         true,
		"/nimi.runtime.v1.RuntimeRemoteAccessService/SetRemoteSourcePaused":      true,

		// RuntimeServiceControlService
		"/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeRestart": true,
		"/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeStop":    true,
	}

	// 1. Every entry in ordinaryAuditUnaryReads / ordinaryAuditStreamReads / sensitiveAuditReads
	// must be a real registered method and obey disjointness + fail-closed invariants.
	for method := range ordinaryAuditUnaryReads {
		if !registeredUnary[method] {
			t.Errorf("ordinaryAuditUnaryReads entry %q is not a registered unary RPC", method)
		}
		if isWriteMethod(method) {
			t.Errorf("ordinaryAuditUnaryReads entry %q must not be a write method", method)
		}
		if _, sensitive := sensitiveAuditReads[method]; sensitive {
			t.Errorf("ordinaryAuditUnaryReads entry %q overlaps sensitiveAuditReads", method)
		}
		if expectedDurableMutations[method] {
			t.Errorf("ordinaryAuditUnaryReads entry %q overlaps expectedDurableMutations", method)
		}
		if requiresDurableAudit(method, true, ordinaryAuditUnaryReads) {
			t.Errorf("ordinary unary read %q requires durable audit on success", method)
		}
		if !requiresDurableAudit(method, false, ordinaryAuditUnaryReads) {
			t.Errorf("ordinary unary read %q must retain durable failure attribution", method)
		}
	}
	for method := range ordinaryAuditStreamReads {
		if !registeredStream[method] {
			t.Errorf("ordinaryAuditStreamReads entry %q is not a registered stream RPC", method)
		}
		if isWriteMethod(method) {
			t.Errorf("ordinaryAuditStreamReads entry %q must not be a write method", method)
		}
		if _, sensitive := sensitiveAuditReads[method]; sensitive {
			t.Errorf("ordinaryAuditStreamReads entry %q overlaps sensitiveAuditReads", method)
		}
		if expectedDurableMutations[method] {
			t.Errorf("ordinaryAuditStreamReads entry %q overlaps expectedDurableMutations", method)
		}
		if requiresDurableAudit(method, true, ordinaryAuditStreamReads) {
			t.Errorf("ordinary stream read %q requires durable audit on success", method)
		}
		if !requiresDurableAudit(method, false, ordinaryAuditStreamReads) {
			t.Errorf("ordinary stream read %q must retain durable failure attribution", method)
		}
	}
	for method := range sensitiveAuditReads {
		isUnary := registeredUnary[method]
		isStream := registeredStream[method]
		if !isUnary && !isStream {
			t.Errorf("sensitiveAuditReads entry %q is not a registered RPC", method)
		}
		if expectedDurableMutations[method] {
			t.Errorf("sensitiveAuditReads entry %q overlaps expectedDurableMutations", method)
		}
		// Defense-in-depth: even if passed in an ordinaryReads map, sensitiveAuditReads wins.
		if !requiresDurableAudit(method, true, map[string]struct{}{method: {}}) {
			t.Errorf("sensitive read %q failed defense-in-depth override", method)
		}
		if isUnary && (!requiresDurableAudit(method, true, ordinaryAuditUnaryReads) || !requiresDurableAudit(method, false, ordinaryAuditUnaryReads)) {
			t.Errorf("sensitive unary read %q must audit on both success and failure", method)
		}
		if isStream && (!requiresDurableAudit(method, true, ordinaryAuditStreamReads) || !requiresDurableAudit(method, false, ordinaryAuditStreamReads)) {
			t.Errorf("sensitive stream read %q must audit on both success and failure", method)
		}
	}
	for method := range expectedDurableMutations {
		if !registeredUnary[method] && !registeredStream[method] {
			t.Errorf("expectedDurableMutations entry %q is not a registered RPC", method)
		}
	}

	// 2. Exhaustive partition check over EVERY registered gRPC method from GetServiceInfo():
	// every registered method MUST belong to exactly one class (ordinary read, sensitive read,
	// or mutation/execution), and ZERO mutations may ever skip durable audit.
	checkRegistered := func(method string, ordinaryMap map[string]struct{}, kind string) {
		_, isOrdinary := ordinaryMap[method]
		_, isSensitive := sensitiveAuditReads[method]
		isMutation := expectedDurableMutations[method]
		classes := 0
		if isOrdinary {
			classes++
		}
		if isSensitive {
			classes++
		}
		if isMutation {
			classes++
		}
		if classes != 1 {
			t.Errorf("registered %s method %q has %d audit classifications (ordinary=%v sensitive=%v mutation=%v); every registered RPC must be classified in exactly one bucket",
				kind, method, classes, isOrdinary, isSensitive, isMutation)
			return
		}
		if isOrdinary {
			if requiresDurableAudit(method, true, ordinaryMap) {
				t.Errorf("classified ordinary %s read %q unexpectedly audited on success", kind, method)
			}
			if !requiresDurableAudit(method, false, ordinaryMap) {
				t.Errorf("classified ordinary %s read %q skipped audit on failure", kind, method)
			}
			return
		}
		if !requiresDurableAudit(method, true, ordinaryMap) {
			t.Errorf("durable %s method %q (sensitive=%v mutation=%v) skipped audit on success", kind, method, isSensitive, isMutation)
		}
		if !requiresDurableAudit(method, false, ordinaryMap) {
			t.Errorf("durable %s method %q (sensitive=%v mutation=%v) skipped audit on failure", kind, method, isSensitive, isMutation)
		}
	}
	for method := range registeredUnary {
		checkRegistered(method, ordinaryAuditUnaryReads, "unary")
	}
	for method := range registeredStream {
		checkRegistered(method, ordinaryAuditStreamReads, "stream")
	}

	// 3. Verify unknown/future methods — even with read-like prefixes — ALWAYS fail closed (true).
	unknownMethods := []string{
		"",
		"/nimi.runtime.v1.RuntimeFutureService/GetUnclassified",
		"/nimi.runtime.v1.RuntimeFutureService/ListUnclassified",
		"/nimi.runtime.v1.RuntimeFutureService/ReadSomethingNew",
		"/nimi.runtime.v1.RuntimeFutureService/HeartbeatFuture",
		"/nimi.runtime.v1.RuntimeFutureService/WatchUnclassified",
		"/nimi.runtime.v1.RuntimeFutureService/SubscribeUnclassified",
		"/nimi.runtime.v1.RuntimeLocalService/UnclassifiedRead",
	}
	for _, method := range unknownMethods {
		if !requiresDurableAudit(method, true, ordinaryAuditUnaryReads) || !requiresDurableAudit(method, false, ordinaryAuditUnaryReads) {
			t.Errorf("unknown unary method %q must fail closed to durable audit", method)
		}
		if !requiresDurableAudit(method, true, ordinaryAuditStreamReads) || !requiresDurableAudit(method, false, ordinaryAuditStreamReads) {
			t.Errorf("unknown stream method %q must fail closed to durable audit", method)
		}
	}

	// Private conversation snapshot, message/tool-arg/content, artifact/asset, and
	// private message stream subscription RPCs return private user/model content
	// and MUST write a durable audit row even on success.
	privateConversationUnary := []string{
		"/nimi.runtime.v1.RuntimeAiService/GetLocalAppScenarioJob",
		"/nimi.runtime.v1.RuntimeAiService/GetScenarioJob",
		"/nimi.runtime.v1.RuntimeAiService/GetScenarioArtifacts",
		"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppConversationSnapshot",
		"/nimi.runtime.v1.RuntimeAgentService/GetPublicChatSessionSnapshot",
		"/nimi.runtime.v1.RuntimeAgentService/ListAgentConversationSummaries",
		"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWork",
		"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkToolCalls",
		"/nimi.runtime.v1.RuntimeAgentService/GetAgentPresentationAsset",
		"/nimi.runtime.v1.AgentSessionService/GetSession",
		"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationCall",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/ListRealmChats",
	}
	for _, method := range privateConversationUnary {
		if !requiresDurableAudit(method, true, ordinaryAuditUnaryReads) {
			t.Errorf("private content/message unary read %q must write durable audit on success", method)
		}
	}
	privateConversationStreams := []string{
		"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppConversationEvents",
		"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentWorkEvents",
		"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentRealtimeEvents",
		"/nimi.runtime.v1.AgentSessionService/SubscribeBrainSessionEvents",
		"/nimi.runtime.v1.AgentSessionService/SubscribeBodyOutbox",
		"/nimi.runtime.v1.RuntimeAppService/SubscribeAppMessages",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/SubscribeRealmRealtimeEvents",
	}
	for _, method := range privateConversationStreams {
		if !requiresDurableAudit(method, true, ordinaryAuditStreamReads) {
			t.Errorf("private content/message stream %q must write durable audit on success", method)
		}
	}
	// Plain status polls stay zero-write on success.
	for _, statusPoll := range []string{
		"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWorkStatus",
		"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentRealtimeStatus",
		"/nimi.runtime.v1.RuntimeAgentService/GetConversationAnchorSnapshot",
		"/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth",
	} {
		if requiresDurableAudit(statusPoll, true, ordinaryAuditUnaryReads) {
			t.Errorf("plain status poll %q must stay zero-write on success", statusPoll)
		}
	}
}

func TestUnaryAuditInterceptorLightweightReadSkipsSQLiteAndAuditsFailures(t *testing.T) {
	backend, store := openCountingDurableAuditStore(t, 128, 128)
	interceptor := newUnaryAuditInterceptor(store)

	ordinaryReads := []struct {
		method string
		req    any
		resp   any
		calls  int
	}{
		{
			method: "/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth",
			req:    &runtimev1.GetRuntimeHealthRequest{},
			resp:   &runtimev1.GetRuntimeHealthResponse{Status: runtimev1.RuntimeHealthStatus_RUNTIME_HEALTH_STATUS_READY},
			calls:  4,
		},
		{
			method: "/grpc.health.v1.Health/Check",
			req:    &healthpb.HealthCheckRequest{},
			resp:   &healthpb.HealthCheckResponse{Status: healthpb.HealthCheckResponse_SERVING},
			calls:  3,
		},
		{
			method: "/nimi.runtime.v1.RuntimeAiService/ListScenarioProfiles",
			req:    &runtimev1.ListScenarioProfilesRequest{},
			resp:   &runtimev1.ListScenarioProfilesResponse{},
			calls:  2,
		},
		{
			method: "/nimi.runtime.v1.RuntimeLocalService/ListModelAssets",
			req:    &runtimev1.ListModelAssetsRequest{},
			resp:   &runtimev1.ListModelAssetsResponse{},
			calls:  1,
		},
		{
			method: "/nimi.runtime.v1.AgentSessionService/HeartbeatBodyCarrier",
			req:    &runtimev1.HeartbeatBodyCarrierRequest{},
			resp:   &runtimev1.HeartbeatBodyCarrierResponse{},
			calls:  2,
		},
		{
			method: "/nimi.runtime.v1.RuntimeAiService/ListPresetVoices",
			req:    &runtimev1.ListPresetVoicesRequest{},
			resp:   &runtimev1.ListPresetVoicesResponse{},
			calls:  2,
		},
		{
			method: "/nimi.runtime.v1.RuntimeAgentService/GetAgentState",
			req:    &runtimev1.GetAgentStateRequest{},
			resp:   &runtimev1.GetAgentStateResponse{},
			calls:  2,
		},
	}

	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		"x-nimi-app-id", "nimi.desktop",
		"x-nimi-caller-kind", "desktop-core",
		"x-nimi-caller-id", "desktop.health-poller",
		"x-nimi-trace-id", "trace-lightweight-ok",
	))

	for _, tc := range ordinaryReads {
		for i := 0; i < tc.calls; i++ {
			resp, err := interceptor(ctx, tc.req, &grpc.UnaryServerInfo{FullMethod: tc.method}, func(context.Context, any) (any, error) {
				return tc.resp, nil
			})
			if err != nil || resp == nil {
				t.Fatalf("%s call %d failed: resp=%v err=%v", tc.method, i, resp, err)
			}
		}
	}

	// Zero durable SQLite transactions or rows written for ordinary successful reads.
	if got := backend.writeTx.Load(); got != 0 {
		t.Fatalf("ordinary successful reads triggered %d SQLite WriteTx calls, want 0", got)
	}
	if got := countDurableAuditRows(t, backend.DB()); got != 0 {
		t.Fatalf("durable SQLite audit rows = %d, want 0", got)
	}
	if events := mustListAuditEvents(t, store, &runtimev1.ListAuditEventsRequest{}); len(events.GetEvents()) != 0 {
		t.Fatalf("ListEvents returned %d durable rows, want 0", len(events.GetEvents()))
	}

	// RecordUsage in-memory stats must remain preserved for lightweight reads.
	healthUsage := mustListUsageStats(t, store, &runtimev1.ListUsageStatsRequest{
		Capability: "runtime.audit.get_runtime_health",
	})
	if len(healthUsage.GetRecords()) != 1 || healthUsage.GetRecords()[0].GetRequestCount() != 4 || healthUsage.GetRecords()[0].GetSuccessCount() != 4 {
		t.Fatalf("RecordUsage not preserved for GetRuntimeHealth: %+v", healthUsage.GetRecords())
	}

	// A failure on the EXACT same ordinary read method MUST durably record fault attribution.
	failCtx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		"x-nimi-app-id", "nimi.desktop",
		"x-nimi-caller-kind", "desktop-core",
		"x-nimi-caller-id", "desktop.health-poller",
		"x-nimi-trace-id", "trace-health-fail-001",
	))
	_, failErr := interceptor(
		failCtx,
		&runtimev1.GetRuntimeHealthRequest{},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth"},
		func(context.Context, any) (any, error) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE)
		},
	)
	if status.Code(failErr) != codes.Unavailable {
		t.Fatalf("expected Unavailable error, got %v", failErr)
	}
	if got := backend.writeTx.Load(); got != 1 {
		t.Fatalf("failed ordinary read WriteTx count = %d, want 1", got)
	}
	if got := countDurableAuditRows(t, backend.DB()); got != 1 {
		t.Fatalf("durable SQLite audit rows after failed read = %d, want 1", got)
	}
	events := mustListAuditEvents(t, store, &runtimev1.ListAuditEventsRequest{Domain: "runtime.audit"})
	if len(events.GetEvents()) != 1 {
		t.Fatalf("expected 1 durable failure audit event, got %d", len(events.GetEvents()))
	}
	failedEvent := events.GetEvents()[0]
	if failedEvent.GetOperation() != "get_runtime_health" ||
		failedEvent.GetReasonCode() != runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE ||
		failedEvent.GetAppId() != "nimi.desktop" ||
		failedEvent.GetCallerKind() != runtimev1.CallerKind_CALLER_KIND_DESKTOP_CORE ||
		failedEvent.GetCallerId() != "desktop.health-poller" ||
		failedEvent.GetTraceId() != "trace-health-fail-001" ||
		failedEvent.GetPayload().GetFields()["success"].GetBoolValue() {
		t.Fatalf("unexpected failed ordinary read durable record: %+v", failedEvent)
	}
}

func TestStreamAuditInterceptorLightweightReadSkipsSQLiteAndAuditsFailures(t *testing.T) {
	backend, store := openCountingDurableAuditStore(t, 128, 128)
	interceptor := newStreamAuditInterceptor(store)

	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		"x-nimi-app-id", "nimi.desktop",
		"x-nimi-caller-kind", "desktop-core",
		"x-nimi-trace-id", "trace-health-stream-ok",
	))

	for _, method := range []string{
		"/grpc.health.v1.Health/Watch",
		"/nimi.runtime.v1.RuntimeAuditService/SubscribeRuntimeHealthEvents",
		"/nimi.runtime.v1.RuntimeLocalService/WatchLocalTransfers",
		"/nimi.runtime.v1.AgentSessionService/WatchSessionOverview",
		"/nimi.runtime.v1.RuntimeAuditService/SubscribeDesktopAIActivity",
	} {
		err := interceptor(nil, &recordingServerStream{ctx: ctx}, &grpc.StreamServerInfo{
			FullMethod:     method,
			IsServerStream: true,
		}, func(any, grpc.ServerStream) error {
			return nil
		})
		if err != nil {
			t.Fatalf("%s failed: %v", method, err)
		}
	}

	if got := backend.writeTx.Load(); got != 0 {
		t.Fatalf("lightweight read streams triggered %d SQLite WriteTx calls, want 0", got)
	}
	if got := countDurableAuditRows(t, backend.DB()); got != 0 {
		t.Fatalf("durable SQLite audit rows = %d, want 0", got)
	}
	usage := mustListUsageStats(t, store, &runtimev1.ListUsageStatsRequest{
		Capability: "runtime.audit.subscribe_runtime_health_events",
	})
	if len(usage.GetRecords()) != 1 || usage.GetRecords()[0].GetSuccessCount() != 1 {
		t.Fatalf("RecordUsage not preserved for SubscribeRuntimeHealthEvents: %+v", usage.GetRecords())
	}

	// Failure on the same lightweight read stream MUST persist a durable audit row.
	failCtx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		"x-nimi-app-id", "nimi.desktop",
		"x-nimi-caller-kind", "desktop-core",
		"x-nimi-trace-id", "trace-health-stream-fail",
	))
	err := interceptor(nil, &recordingServerStream{ctx: failCtx}, &grpc.StreamServerInfo{
		FullMethod:     "/nimi.runtime.v1.RuntimeAuditService/SubscribeRuntimeHealthEvents",
		IsServerStream: true,
	}, func(any, grpc.ServerStream) error {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED)
	})
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("expected ResourceExhausted, got %v", err)
	}
	if got := backend.writeTx.Load(); got != 1 || countDurableAuditRows(t, backend.DB()) != 1 {
		t.Fatalf("failed stream read WriteTx=%d rows=%d, want 1/1", got, countDurableAuditRows(t, backend.DB()))
	}
	events := mustListAuditEvents(t, store, &runtimev1.ListAuditEventsRequest{Domain: "runtime.audit"})
	if len(events.GetEvents()) != 1 ||
		events.GetEvents()[0].GetOperation() != "subscribe_runtime_health_events" ||
		events.GetEvents()[0].GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED ||
		events.GetEvents()[0].GetTraceId() != "trace-health-stream-fail" {
		t.Fatalf("unexpected failed stream audit record: %+v", events.GetEvents())
	}
}

func TestAuditInterceptorPreservesDurableTrailForSensitiveReadsAndMutations(t *testing.T) {
	backend, store := openCountingDurableAuditStore(t, 128, 128)
	unary := newUnaryAuditInterceptor(store)
	stream := newStreamAuditInterceptor(store)

	baseCtx := authn.WithIdentity(
		metadata.NewIncomingContext(context.Background(), metadata.Pairs(
			"x-nimi-app-id", "nimi.desktop",
			"x-nimi-app-instance-id", "instance-01",
			"x-nimi-caller-kind", "third-party-app",
			"x-nimi-caller-id", "app:auditor",
			"x-nimi-surface-id", "security-settings",
			"x-nimi-access-token-id", "tok-sec-01",
			"x-nimi-trace-id", "trace-durable-001",
		)),
		&authn.Identity{SubjectUserID: "user-jwt-42"},
	)

	// 1. Sensitive private audit read
	if _, err := unary(
		baseCtx,
		&runtimev1.ListAuditEventsRequest{AppId: "nimi.desktop"},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAuditService/ListAuditEvents"},
		func(context.Context, any) (any, error) { return &runtimev1.ListAuditEventsResponse{}, nil },
	); err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}

	// 2. Sensitive connector/credential read
	if _, err := unary(
		baseCtx,
		&runtimev1.GetConnectorRequest{ConnectorId: "conn-1"},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeConnectorService/GetConnector"},
		func(context.Context, any) (any, error) { return &runtimev1.GetConnectorResponse{}, nil },
	); err != nil {
		t.Fatalf("GetConnector: %v", err)
	}

	// 3. Auth / session action
	if _, err := unary(
		baseCtx,
		&runtimev1.OpenExternalPrincipalSessionRequest{AppId: "nimi.desktop"},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAuthService/OpenExternalPrincipalSession"},
		func(context.Context, any) (any, error) {
			return &runtimev1.OpenExternalPrincipalSessionResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
		},
	); err != nil {
		t.Fatalf("OpenExternalPrincipalSession: %v", err)
	}

	// 4. Billing / AI execution action
	if _, err := unary(
		baseCtx,
		scenarioExecuteTextRequest("nimi.desktop", "body-user-ignored", "cloud/gpt-4o"),
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAiService/ExecuteScenario"},
		func(context.Context, any) (any, error) {
			return &runtimev1.ExecuteScenarioResponse{
				ModelResolved: "gpt-4o",
				Usage:         &runtimev1.UsageStats{InputTokens: 20, OutputTokens: 10, ComputeMs: 45},
			}, nil
		},
	); err != nil {
		t.Fatalf("ExecuteScenario: %v", err)
	}

	// 5. Business / credential mutation
	if _, err := unary(
		baseCtx,
		&runtimev1.CreateConnectorRequest{Provider: "openai"},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeConnectorService/CreateConnector"},
		func(context.Context, any) (any, error) { return &runtimev1.CreateConnectorResponse{}, nil },
	); err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}

	// 6. Sensitive stream export
	if err := stream(
		nil,
		&recordingServerStream{ctx: baseCtx},
		&grpc.StreamServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAuditService/ExportAuditEvents", IsServerStream: true},
		func(any, grpc.ServerStream) error { return nil },
	); err != nil {
		t.Fatalf("ExportAuditEvents: %v", err)
	}

	// 7. Unclassified method (fail-closed default MUST stay durably audited)
	if _, err := unary(
		baseCtx,
		struct{}{},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeFutureService/ReadUnclassified"},
		func(context.Context, any) (any, error) { return struct{}{}, nil },
	); err != nil {
		t.Fatalf("unclassified method: %v", err)
	}

	const wantDurable = 7
	if got := backend.writeTx.Load(); got != wantDurable {
		t.Fatalf("durable WriteTx count = %d, want %d", got, wantDurable)
	}
	if got := countDurableAuditRows(t, backend.DB()); got != wantDurable {
		t.Fatalf("durable SQLite audit rows = %d, want %d", got, wantDurable)
	}

	allEvents := mustListAuditEvents(t, store, &runtimev1.ListAuditEventsRequest{PageSize: 50})
	if len(allEvents.GetEvents()) != wantDurable {
		t.Fatalf("ListEvents count = %d, want %d", len(allEvents.GetEvents()), wantDurable)
	}
	byMethod := make(map[string]*runtimev1.AuditEventRecord, wantDurable)
	for _, ev := range allEvents.GetEvents() {
		method := ev.GetPayload().GetFields()["grpc_method"].GetStringValue()
		byMethod[method] = ev
		if ev.GetAppId() != "nimi.desktop" ||
			ev.GetSubjectUserId() != "user-jwt-42" ||
			ev.GetCallerKind() != runtimev1.CallerKind_CALLER_KIND_THIRD_PARTY_APP ||
			ev.GetCallerId() != "app:auditor" ||
			ev.GetSurfaceId() != "security-settings" ||
			ev.GetTokenId() != "tok-sec-01" ||
			ev.GetTraceId() != "trace-durable-001" ||
			ev.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
			t.Fatalf("incomplete attribution on durable record for %q: %+v", method, ev)
		}
	}
	aiEvent := byMethod["/nimi.runtime.v1.RuntimeAiService/ExecuteScenario"]
	if aiEvent == nil || !aiEvent.GetPayload().GetFields()["ai_execution"].GetBoolValue() ||
		aiEvent.GetPayload().GetFields()["model_id"].GetStringValue() != "gpt-4o" {
		t.Fatalf("ExecuteScenario missing AI execution durable payload: %+v", aiEvent)
	}
	for _, expectedMethod := range []string{
		"/nimi.runtime.v1.RuntimeAuditService/ListAuditEvents",
		"/nimi.runtime.v1.RuntimeConnectorService/GetConnector",
		"/nimi.runtime.v1.RuntimeAuthService/OpenExternalPrincipalSession",
		"/nimi.runtime.v1.RuntimeAiService/ExecuteScenario",
		"/nimi.runtime.v1.RuntimeConnectorService/CreateConnector",
		"/nimi.runtime.v1.RuntimeAuditService/ExportAuditEvents",
		"/nimi.runtime.v1.RuntimeFutureService/ReadUnclassified",
	} {
		if byMethod[expectedMethod] == nil {
			t.Fatalf("missing durable SQLite audit record for %q", expectedMethod)
		}
	}
}

func TestAuditInterceptorRealPublicGRPCChainLightweightReadVsSensitiveRead(t *testing.T) {
	productControlRoot := filepath.Join(t.TempDir(), ".nimi")
	cfg := config.Config{
		GRPCAddr:             "127.0.0.1:0",
		HTTPAddr:             "127.0.0.1:0",
		ShutdownTimeout:      2 * time.Second,
		LocalStatePath:       filepath.Join(productControlRoot, "runtime", "local-state.json"),
		AuditRingBufferSize:  64,
		UsageStatsBufferSize: 64,
		IdempotencyCapacity:  32,
	}
	state := health.NewState()
	state.SetStatus(health.StatusReady, "ready")
	server, err := newServer(cfg, state, slog.New(slog.NewTextHandler(io.Discard, nil)), "test", nil, productControlRoot, localservice.ProductControlDataRootSecurityBinding{})
	if err != nil {
		t.Fatalf("newServer: %v", err)
	}
	server.SyncServingState()

	listener := bufconn.Listen(1024 * 1024)
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.grpcServer.Serve(listener) }()
	t.Cleanup(func() {
		_ = server.Stop(context.Background())
		_ = listener.Close()
		_ = <-serveDone
	})

	conn, err := grpc.NewClient(
		"passthrough:///d7-audit-chain-test",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return listener.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
	)
	if err != nil {
		t.Fatalf("dial bufconn: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })

	envelopeCtx := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		"x-nimi-protocol-version", "1.0.0",
		"x-nimi-participant-protocol-version", "1.0.0",
		"x-nimi-participant-id", "test-client",
		"x-nimi-domain", "runtime.rpc",
		"x-nimi-app-id", "nimi.desktop",
		"x-nimi-caller-kind", "desktop-core",
		"x-nimi-caller-id", "desktop.test",
	))

	healthClient := healthpb.NewHealthClient(conn)
	for i := 0; i < 5; i++ {
		resp, err := healthClient.Check(envelopeCtx, &healthpb.HealthCheckRequest{})
		if err != nil || resp.GetStatus() != healthpb.HealthCheckResponse_SERVING {
			t.Fatalf("Health.Check[%d] = %v err=%v", i, resp, err)
		}
	}
	aiClient := runtimev1.NewRuntimeAiServiceClient(conn)
	for i := 0; i < 3; i++ {
		resp, err := aiClient.ListScenarioProfiles(envelopeCtx, &runtimev1.ListScenarioProfilesRequest{})
		if err != nil || len(resp.GetProfiles()) == 0 {
			t.Fatalf("ListScenarioProfiles[%d] = %v err=%v", i, resp, err)
		}
	}

	if got := countDurableAuditRows(t, server.persistenceBackend.DB()); got != 0 {
		t.Fatalf("ordinary reads over real gRPC server wrote %d durable audit rows, want 0", got)
	}

	// Sensitive read over the exact same real gRPC server MUST persist durably.
	auditClient := runtimev1.NewRuntimeAuditServiceClient(conn)
	if _, err := auditClient.ListAuditEvents(envelopeCtx, &runtimev1.ListAuditEventsRequest{AppId: "nimi.desktop"}); err != nil {
		t.Fatalf("ListAuditEvents over real gRPC server: %v", err)
	}
	if got := countDurableAuditRows(t, server.persistenceBackend.DB()); got != 1 {
		t.Fatalf("sensitive ListAuditEvents over real gRPC server wrote %d durable rows, want 1", got)
	}
	events := mustListAuditEvents(t, server.AuditStore(), &runtimev1.ListAuditEventsRequest{Domain: "runtime.audit"})
	if len(events.GetEvents()) != 1 || events.GetEvents()[0].GetOperation() != "list_audit_events" {
		t.Fatalf("unexpected durable event from real gRPC ListAuditEvents: %+v", events.GetEvents())
	}
}

func TestAuditInterceptorConcurrentLightweightReadsAndDurableWrites(t *testing.T) {
	backend, store := openCountingDurableAuditStore(t, 512, 1024)
	unary := newUnaryAuditInterceptor(store)
	stream := newStreamAuditInterceptor(store)

	const (
		ordinaryWorkers      = 8
		ordinaryReadsEach    = 25
		ordinaryFailuresEach = 2
		sensitiveWorkers     = 4
		sensitiveReadsEach   = 10
		mutationWorkers      = 4
		mutationsEach        = 10
	)

	stopObservers := make(chan struct{})
	var observerWG sync.WaitGroup
	for o := 0; o < 2; o++ {
		observerWG.Add(1)
		go func() {
			defer observerWG.Done()
			for {
				select {
				case <-stopObservers:
					return
				default:
					_, _ = store.ListEvents(&runtimev1.ListAuditEventsRequest{PageSize: 20})
					_, _ = store.ListUsage(&runtimev1.ListUsageStatsRequest{PageSize: 20})
				}
			}
		}()
	}

	var wg sync.WaitGroup
	// Concurrent ordinary non-sensitive reads (successes + occasional failures).
	for w := 0; w < ordinaryWorkers; w++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
				"x-nimi-app-id", fmt.Sprintf("app-read-%d", worker%3),
				"x-nimi-caller-kind", "desktop-core",
				"x-nimi-trace-id", fmt.Sprintf("trace-ord-%d", worker),
			))
			for i := 0; i < ordinaryReadsEach; i++ {
				if i%5 == 0 {
					if err := stream(
						nil,
						&recordingServerStream{ctx: ctx},
						&grpc.StreamServerInfo{FullMethod: "/grpc.health.v1.Health/Watch", IsServerStream: true},
						func(any, grpc.ServerStream) error { return nil },
					); err != nil {
						t.Errorf("ordinary stream read failed: %v", err)
					}
					continue
				}
				method := "/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth"
				if i%2 == 1 {
					method = "/nimi.runtime.v1.RuntimeLocalService/ListModelAssets"
				}
				if _, err := unary(ctx, struct{}{}, &grpc.UnaryServerInfo{FullMethod: method}, func(context.Context, any) (any, error) {
					return struct{}{}, nil
				}); err != nil {
					t.Errorf("ordinary unary read %s failed: %v", method, err)
				}
			}
			for f := 0; f < ordinaryFailuresEach; f++ {
				_, _ = unary(
					ctx,
					&runtimev1.GetRuntimeHealthRequest{},
					&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth"},
					func(context.Context, any) (any, error) {
						return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE)
					},
				)
			}
		}(w)
	}

	// Concurrent sensitive reads.
	for w := 0; w < sensitiveWorkers; w++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
				"x-nimi-app-id", "nimi.desktop",
				"x-nimi-caller-kind", "desktop-core",
				"x-nimi-trace-id", fmt.Sprintf("trace-sens-%d", worker),
			))
			for i := 0; i < sensitiveReadsEach; i++ {
				method := "/nimi.runtime.v1.RuntimeAuditService/ListAuditEvents"
				if i%2 == 1 {
					method = "/nimi.runtime.v1.RuntimeConnectorService/GetConnector"
				}
				if _, err := unary(ctx, struct{}{}, &grpc.UnaryServerInfo{FullMethod: method}, func(context.Context, any) (any, error) {
					return struct{}{}, nil
				}); err != nil {
					t.Errorf("sensitive read %s failed: %v", method, err)
				}
			}
		}(w)
	}

	// Concurrent mutations / AI executions.
	for w := 0; w < mutationWorkers; w++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
				"x-nimi-app-id", "nimi.desktop",
				"x-nimi-caller-kind", "third-party-app",
				"x-nimi-caller-id", fmt.Sprintf("app:writer-%d", worker),
				"x-nimi-trace-id", fmt.Sprintf("trace-mut-%d", worker),
			))
			for i := 0; i < mutationsEach; i++ {
				if i%2 == 0 {
					req := scenarioExecuteTextRequest("nimi.desktop", "user-concurrent", "local/qwen2.5")
					if _, err := unary(ctx, req, &grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAiService/ExecuteScenario"}, func(context.Context, any) (any, error) {
						return &runtimev1.ExecuteScenarioResponse{ModelResolved: "qwen2.5"}, nil
					}); err != nil {
						t.Errorf("ExecuteScenario failed: %v", err)
					}
				} else {
					if _, err := unary(ctx, &runtimev1.CreateConnectorRequest{Provider: "openai"}, &grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeConnectorService/CreateConnector"}, func(context.Context, any) (any, error) {
						return &runtimev1.CreateConnectorResponse{}, nil
					}); err != nil {
						t.Errorf("CreateConnector failed: %v", err)
					}
				}
			}
		}(w)
	}

	wg.Wait()
	close(stopObservers)
	observerWG.Wait()

	wantDurable := int64(ordinaryWorkers*ordinaryFailuresEach + sensitiveWorkers*sensitiveReadsEach + mutationWorkers*mutationsEach)
	if got := backend.writeTx.Load(); got != wantDurable {
		t.Fatalf("concurrent durable WriteTx count = %d, want %d", got, wantDurable)
	}
	if got := int64(countDurableAuditRows(t, backend.DB())); got != wantDurable {
		t.Fatalf("concurrent durable SQLite audit rows = %d, want %d", got, wantDurable)
	}
}
