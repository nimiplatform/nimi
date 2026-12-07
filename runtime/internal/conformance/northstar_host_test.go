//go:build nimi_acceptance_local_mock

package conformance

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/grpcserver"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	aiservice "github.com/nimiplatform/nimi/runtime/internal/services/ai"
	auditservice "github.com/nimiplatform/nimi/runtime/internal/services/audit"
	connectorservice "github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	localservice "github.com/nimiplatform/nimi/runtime/internal/services/localservice"
	runtimeagentservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	runtimeartifactservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc"
	grpcHealth "google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/metadata"
)

type northStarMemorySecretStore struct {
	mu      sync.Mutex
	secrets map[string]string
}

func (s *northStarMemorySecretStore) WriteSecret(id, payload string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.secrets == nil {
		s.secrets = make(map[string]string)
	}
	s.secrets[id] = payload
	return nil
}

func (s *northStarMemorySecretStore) ReadSecret(id string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.secrets[id]
	return v, ok, nil
}

func (s *northStarMemorySecretStore) DeleteSecret(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.secrets, id)
	return nil
}

type northStarLocalAppBinding struct {
	operation  accountservice.LocalAppOperation
	capability string
}

var northStarLocalAppMethods = map[string]northStarLocalAppBinding{
	"/nimi.runtime.v1.RuntimeAiService/GenerateLocalAppTextCandidate":      {localappop.OperationTextCandidateGenerate, localappop.AppOperationIDTextCandidateGenerate},
	"/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn":             {localappop.OperationTextTurnStream, localappop.AppOperationIDTextTurnStream},
	"/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario":            {localappop.OperationScenarioExecute, localappop.AppOperationIDScenarioExecute},
	"/nimi.runtime.v1.RuntimeAiService/SubmitLocalAppScenarioJob":          {localappop.OperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit},
	"/nimi.runtime.v1.RuntimeAiService/GetLocalAppScenarioJob":             {localappop.OperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet},
	"/nimi.runtime.v1.RuntimeAiService/SubscribeLocalAppScenarioJobEvents": {localappop.OperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe},
	"/nimi.runtime.v1.RuntimeAiService/CancelLocalAppScenarioJob":          {localappop.OperationScenarioJobCancel, localappop.AppOperationIDScenarioJobCancel},
	"/nimi.runtime.v1.RuntimeAiService/ReadLocalAppArtifact":               {localappop.OperationArtifactRead, localappop.AppOperationIDArtifactRead},
	"/nimi.runtime.v1.RuntimeAiService/UploadLocalAppArtifact":             {localappop.OperationArtifactUpload, localappop.AppOperationIDArtifactUpload},
	"/nimi.runtime.v1.RuntimeAiService/ListLocalAppVoiceAssets":            {localappop.OperationVoiceAssetsList, localappop.AppOperationIDVoiceAssetsList},
	"/nimi.runtime.v1.RuntimeAiService/DeleteLocalAppVoiceAsset":           {localappop.OperationVoiceAssetsDelete, localappop.AppOperationIDVoiceAssetsDelete},
}

type northStarHostAuth struct {
	accountID       string
	desktopAppID    string
	localAppID      string
	localAppSubject string
	bootEpoch       protectedlocal.Identifier
	invalidated     <-chan struct{}
}

func (a northStarHostAuth) attachContext(ctx context.Context, fullMethod string, req any) context.Context {
	_ = grpc.SetHeader(ctx, metadata.Pairs("x-nimi-runtime-version", "0.0.0-northstar"))
	if binding, isLocalApp := northStarLocalAppMethods[fullMethod]; isLocalApp {
		appID := incomingMetadataValue(ctx, "x-nimi-app-id")
		if appID == "" {
			appID = a.localAppID
		}
		decision := accountservice.LocalAppCallerDecision{
			AccountID:            a.accountID,
			AppID:                appID,
			RegisteredAppSubject: a.localAppSubject,
			Operation:            binding.operation,
			AuthorityClass:       localappop.AuthorityClassAppAccess,
			OperationCapability:  binding.capability,
			ExpiresAt:            time.Now().UTC().Add(time.Hour),
		}
		ctx = accountservice.ContextWithAuthorizedLocalAppDecision(ctx, decision)
		return authn.WithIdentity(ctx, &authn.Identity{SubjectUserID: a.accountID})
	}

	projection := &runtimev1.AccountProjection{
		AccountId:          a.accountID,
		RealmEnvironmentId: "northstar-local-mock",
	}
	principal := protectedprincipal.NewDesktopAccountProduct(projection, 1, a.bootEpoch, a.invalidated)
	ctx = protectedprincipal.With(ctx, principal)
	ctx = authn.WithIdentity(ctx, &authn.Identity{SubjectUserID: a.accountID})

	if targetAppID := aiConfigRequestOwnerAppID(req); targetAppID != "" {
		ctx = protectedprincipal.ContextWithAuthorizedAppOwnerDecision(ctx, targetAppID)
	}
	return ctx
}

func aiConfigRequestOwnerAppID(req any) string {
	switch r := req.(type) {
	case *runtimev1.OverwriteAppAIConfigRequest:
		return strings.TrimSpace(r.GetConfig().GetOwner().GetApp().GetAppId())
	case *runtimev1.GetAppAIConfigRequest:
		return strings.TrimSpace(r.GetOwner().GetApp().GetAppId())
	case *runtimev1.ListAppAIConfigOptionsRequest:
		return strings.TrimSpace(r.GetOwner().GetApp().GetAppId())
	default:
		return ""
	}
}

func incomingMetadataValue(ctx context.Context, key string) string {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return ""
	}
	values := md.Get(key)
	if len(values) == 0 {
		return ""
	}
	return strings.TrimSpace(values[0])
}

type northStarWrappedStream struct {
	grpc.ServerStream
	ctx context.Context
}

func (w *northStarWrappedStream) Context() context.Context {
	return w.ctx
}

// TestNorthStarAcceptanceHost runs a test-only, isolated loopback gRPC host
// wiring the real production Runtime services for frozen-binary falsification
// (scripts/accept-runtime-north-star.mjs --mode=local-mock).
//
// It is guarded by `//go:build nimi_acceptance_local_mock` so production
// `cmd/nimi` and `grpcserver/interceptor_public_transport.go` stay untouched.
func TestNorthStarAcceptanceHost(t *testing.T) {
	stateDir := strings.TrimSpace(os.Getenv("NIMI_NORTH_STAR_STATE_DIR"))
	if stateDir == "" {
		stateDir = t.TempDir()
	} else if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatalf("create state dir: %v", err)
	}

	accountID := strings.TrimSpace(os.Getenv("NIMI_NORTH_STAR_ACCOUNT_ID"))
	if accountID == "" {
		accountID = "northstar-account-1"
	}
	localAppID := strings.TrimSpace(os.Getenv("NIMI_NORTH_STAR_LOCAL_APP_ID"))
	if localAppID == "" {
		localAppID = "app.northstar.gallery"
	}
	localAppSubject := strings.TrimSpace(os.Getenv("NIMI_NORTH_STAR_LOCAL_APP_SUBJECT"))
	if localAppSubject == "" {
		localAppSubject = "subject-northstar-gallery"
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if strings.EqualFold(strings.TrimSpace(os.Getenv("NIMI_NORTH_STAR_LOG")), "1") ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("NIMI_NORTH_STAR_LOG")), "true") {
		logger = slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelDebug}))
	}

	localStatePath := filepath.Join(stateDir, "local-state.json")
	backend, err := runtimepersistence.Open(logger, localStatePath, runtimeagentservice.ValidateConversationStorage)
	if err != nil {
		t.Fatalf("open persistence backend: %v", err)
	}
	defer func() { _ = backend.Close() }()

	healthState := health.NewState()
	auditStore := auditlog.New(4096, 4096)
	aiObservation := aitelemetry.Open(backend, logger)
	defer func() { _ = aiObservation.Close() }()

	connStore := connectorservice.NewConnectorStoreWithMemorySecrets(filepath.Join(stateDir, "connectors"))
	if err := connStore.ReconcileStartup(); err != nil {
		t.Fatalf("reconcile connector store: %v", err)
	}

	extSecrets := &northStarMemorySecretStore{}
	externalExecStore := externalexecservice.NewStore(stateDir, extSecrets)
	if err := externalExecStore.ReconcileStartup(); err != nil {
		t.Fatalf("reconcile external executor store: %v", err)
	}
	externalExecRegistry, err := grpcserver.NewDefaultExternalExecutorRegistry(externalExecStore)
	if err != nil {
		t.Fatalf("create default external executor registry: %v", err)
	}
	externalExecSvc := externalexecservice.New(logger, externalExecStore, externalExecRegistry, auditStore)

	artifactStore, err := runtimeartifactservice.NewDiskStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatalf("init runtime artifact store: %v", err)
	}
	if err := artifactStore.ReconcileAbandonedWrites(); err != nil {
		t.Fatalf("reconcile artifact store: %v", err)
	}

	aiConfigStore, err := aiconfig.NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("init AIConfig store: %v", err)
	}

	cfg := config.Config{
		GRPCAddr:                      "127.0.0.1:0",
		HTTPAddr:                      "127.0.0.1:0",
		ShutdownTimeout:               5 * time.Second,
		LocalStatePath:                localStatePath,
		AllowLoopbackProviderEndpoint: true,
		AIHTTPTimeoutSeconds:          30,
		GlobalConcurrencyLimit:        8,
		PerAppConcurrencyLimit:        4,
		IdempotencyCapacity:           1024,
		AuditRingBufferSize:           4096,
		UsageStatsBufferSize:          4096,
		SessionTTLMinSeconds:          60,
		SessionTTLMaxSeconds:          3600,
	}

	aiSvc, err := aiservice.New(logger, auditStore, connStore, cfg)
	if err != nil {
		t.Fatalf("init ai service: %v", err)
	}
	aiSvc.SetRuntimeArtifactStore(artifactStore)
	aiSvc.SetAIObservationStore(aiObservation)
	aiSvc.SetAIConfigStore(aiConfigStore)
	aiSvc.SetExternalExecutorRegistry(externalExecRegistry)
	aiSvc.SetExternalExecutorService(externalExecSvc)
	if err := aiSvc.ReconcileNativeBodyPublications(); err != nil {
		t.Fatalf("reconcile native body publications: %v", err)
	}

	localSvc, err := localservice.NewRuntimeWithProductControlDataRoot(logger, auditStore, localStatePath, 512, "", "")
	if err != nil {
		t.Fatalf("init local service: %v", err)
	}
	defer localSvc.Close()
	aiSvc.SetLocalExecutionResolver(localSvc)

	connSvc := connectorservice.New(logger, connStore, auditStore)
	connSvc.SetCloudProvider(aiSvc.CloudProvider())
	connSvc.SetModelCatalogResolver(aiSvc.SpeechCatalogResolver())

	artifactSvc := runtimeartifactservice.New(artifactStore, logger)
	auditSvc := auditservice.New(healthState, logger, auditStore)
	auditSvc.SetAIObservationStore(aiObservation)

	invalidated := make(chan struct{})
	defer close(invalidated)

	var bootEpoch protectedlocal.Identifier
	bootEpoch[0] = 1

	auth := northStarHostAuth{
		accountID:       accountID,
		desktopAppID:    envelope.ProtectedDesktopAppID,
		localAppID:      localAppID,
		localAppSubject: localAppSubject,
		bootEpoch:       bootEpoch,
		invalidated:     invalidated,
	}

	grpcSrv := grpc.NewServer(
		grpc.MaxRecvMsgSize(runtimeartifactservice.MaxInlineBytes+(1<<20)),
		grpc.MaxSendMsgSize(runtimeartifactservice.MaxInlineBytes+(1<<20)),
		grpc.UnaryInterceptor(func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
			return handler(auth.attachContext(ctx, info.FullMethod, req), req)
		}),
		grpc.StreamInterceptor(func(srv any, ss grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
			wrapped := &northStarWrappedStream{
				ServerStream: ss,
				ctx:          auth.attachContext(ss.Context(), info.FullMethod, nil),
			}
			return handler(srv, wrapped)
		}),
	)

	healthSrv := grpcHealth.NewServer()
	healthSrv.SetServingStatus("", healthpb.HealthCheckResponse_SERVING)
	healthState.SetStatus(health.StatusReady, "ready")

	healthpb.RegisterHealthServer(grpcSrv, healthSrv)
	runtimev1.RegisterRuntimeConnectorServiceServer(grpcSrv, connSvc)
	runtimev1.RegisterRuntimeAiServiceServer(grpcSrv, aiSvc)
	runtimev1.RegisterRuntimeExternalExecutorServiceServer(grpcSrv, externalExecSvc)
	runtimev1.RegisterRuntimeArtifactServiceServer(grpcSrv, artifactSvc)
	runtimev1.RegisterRuntimeLocalServiceServer(grpcSrv, localSvc)
	runtimev1.RegisterRuntimeAuditServiceServer(grpcSrv, auditSvc)

	grpcLis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen grpc: %v", err)
	}
	defer func() { _ = grpcLis.Close() }()

	shutdownCh := make(chan struct{})
	var shutdownOnce sync.Once
	triggerShutdown := func() {
		shutdownOnce.Do(func() { close(shutdownCh) })
	}

	recordsDir := filepath.Join(filepath.Dir(localStatePath), "runtime-artifacts", "records")
	mux := http.NewServeMux()
	mux.HandleFunc("/delete-artifact", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		if id == "" {
			http.Error(w, "missing id query param", http.StatusBadRequest)
			return
		}
		if err := artifactStore.Delete(id); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]any{"deleted": false, "error": err.Error()})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"deleted": true, "artifactId": id})
	})
	mux.HandleFunc("/inspect-job-bodies", func(w http.ResponseWriter, r *http.Request) {
		entries, err := os.ReadDir(recordsDir)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		var total int
		var unpublishedIDs []string
		var publishedIDs []string
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			total++
			raw, readErr := os.ReadFile(filepath.Join(recordsDir, entry.Name()))
			if readErr != nil {
				continue
			}
			var rec struct {
				ArtifactID   string `json:"artifact_id"`
				JobCandidate *struct {
					Complete  bool `json:"complete"`
					Published bool `json:"published"`
				} `json:"job_candidate"`
			}
			if json.Unmarshal(raw, &rec) == nil && rec.JobCandidate != nil {
				if rec.JobCandidate.Published {
					publishedIDs = append(publishedIDs, rec.ArtifactID)
				} else {
					unpublishedIDs = append(unpublishedIDs, rec.ArtifactID)
				}
			}
		}
		if unpublishedIDs == nil {
			unpublishedIDs = []string{}
		}
		if publishedIDs == nil {
			publishedIDs = []string{}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"totalRecords":                 total,
			"unpublishedJobCandidateCount": len(unpublishedIDs),
			"unpublishedJobCandidateIds":   unpublishedIDs,
			"publishedJobOutputCount":      len(publishedIDs),
			"publishedJobOutputIds":        publishedIDs,
		})
	})
	mux.HandleFunc("/shutdown", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
		go triggerShutdown()
	})

	ctrlLis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen control http: %v", err)
	}
	defer func() { _ = ctrlLis.Close() }()

	ctrlSrv := &http.Server{Handler: mux}
	go func() {
		if err := ctrlSrv.Serve(ctrlLis); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintf(os.Stderr, "northstar control http error: %v\n", err)
		}
	}()

	grpcErrCh := make(chan error, 1)
	go func() {
		grpcErrCh <- grpcSrv.Serve(grpcLis)
	}()

	readyPayload, err := json.Marshal(map[string]any{
		"grpcAddr":     grpcLis.Addr().String(),
		"controlAddr":  ctrlLis.Addr().String(),
		"stateDir":     stateDir,
		"accountId":    accountID,
		"desktopAppId": envelope.ProtectedDesktopAppID,
		"localAppId":   localAppID,
	})
	if err != nil {
		t.Fatalf("marshal ready payload: %v", err)
	}
	fmt.Printf("NIMI_NORTH_STAR_READY %s\n", string(readyPayload))

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sigCh)

	select {
	case <-shutdownCh:
	case <-sigCh:
	case err := <-grpcErrCh:
		if err != nil {
			t.Fatalf("grpc serve failed: %v", err)
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = ctrlSrv.Shutdown(ctx)
	grpcSrv.GracefulStop()
}
