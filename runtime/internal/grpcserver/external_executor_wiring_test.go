package grpcserver

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
)

func TestDefaultExternalExecutorRegistryRegistersNarrowAdapters(t *testing.T) {
	reg, err := NewDefaultExternalExecutorRegistry()
	if err != nil {
		t.Fatal(err)
	}

	for _, kind := range []externalexec.AdapterKind{
		externalexec.AdapterOllama,
		externalexec.AdapterComfyUIServer,
		externalexec.AdapterComfyAPIV2,
	} {
		if _, ok := reg.Inspector(kind); !ok {
			t.Fatalf("expected EndpointInspector registered for %s", kind)
		}
	}

	// Narrow interface enforcement: Ollama implements TextEmbedExecutor ONLY;
	// ComfyUI dialects implement MediaJobExecutor ONLY.
	if _, ok := reg.TextEmbed(externalexec.AdapterOllama); !ok {
		t.Fatal("expected TextEmbedExecutor registered for ollama")
	}
	if _, ok := reg.MediaJob(externalexec.AdapterOllama); ok {
		t.Fatal("ollama must NOT be registered as MediaJobExecutor")
	}
	for _, comfyKind := range []externalexec.AdapterKind{
		externalexec.AdapterComfyUIServer,
		externalexec.AdapterComfyAPIV2,
	} {
		if _, ok := reg.MediaJob(comfyKind); !ok {
			t.Fatalf("expected MediaJobExecutor registered for %s", comfyKind)
		}
		if _, ok := reg.TextEmbed(comfyKind); ok {
			t.Fatalf("%s must NOT be registered as TextEmbedExecutor", comfyKind)
		}
	}
}

func TestNonProductionServerWiresExternalExecutorServiceAndStatePartition(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "runtime-state")
	dataRoot := filepath.Join(dir, "shared-data-root")
	cfg := config.Config{
		GRPCAddr:             "127.0.0.1:0",
		LocalStatePath:       filepath.Join(stateDir, "local-state.json"),
		DataRootRef:          dataRoot,
		IdempotencyCapacity:  128,
		AuditRingBufferSize:  128,
		UsageStatsBufferSize: 128,
		SessionTTLMinSeconds: 60,
		SessionTTLMaxSeconds: 3600,
	}
	srv, err := NewNonProductionAtProductControlRoot(
		cfg,
		health.NewState(),
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		"test-version",
		filepath.Join(dir, ".nimi"),
	)
	if err != nil {
		t.Fatalf("NewNonProductionAtProductControlRoot: %v", err)
	}
	t.Cleanup(func() { srv.Stop(context.Background()) })

	if srv.ExternalExecutorService() == nil {
		t.Fatal("ExternalExecutorService not wired on Server")
	}
	if srv.ExternalExecutorRegistry() == nil {
		t.Fatal("ExternalExecutorRegistry not wired on Server")
	}
	if srv.AIService().ExternalExecutorService() != srv.ExternalExecutorService() {
		t.Fatal("ExternalExecutorService not injected into AIService")
	}
	if srv.AIService().ExternalExecutorRegistry() != srv.ExternalExecutorRegistry() {
		t.Fatal("ExternalExecutorRegistry not injected into AIService")
	}

	// Verify r012 state partition lives under stateDir/external_executors, NOT under DataRootRef!
	wantDir := filepath.Join(stateDir, externalexecservice.StatePartitionSubdir)
	if got := srv.ExternalExecutorService().Store().StateDir(); got != wantDir {
		t.Fatalf("ExternalExecutor Store StateDir = %q, want %q (must NOT be under DataRootRef %q)", got, wantDir, dataRoot)
	}

	// Verify RuntimeExternalExecutorService is registered on gRPC server.
	serviceName := runtimev1.RuntimeExternalExecutorService_ServiceDesc.ServiceName
	if _, ok := srv.grpcServer.GetServiceInfo()[serviceName]; !ok {
		t.Fatalf("service %s not registered on non-prod gRPC server", serviceName)
	}
}

func TestProtectedLocalAppServerNeverRegistersExternalExecutorService(t *testing.T) {
	localAppSrv := newProtectedLocalAppRPCServer(
		&runtimev1.UnimplementedRuntimeServiceControlServiceServer{},
		&runtimev1.UnimplementedRuntimeAuthServiceServer{},
		&runtimev1.UnimplementedRuntimeAccountServiceServer{},
		&runtimev1.UnimplementedRuntimeRealmRealtimeServiceServer{},
		&runtimev1.UnimplementedRuntimeLocalServiceServer{},
		&runtimev1.UnimplementedRuntimeAiServiceServer{},
		&runtimev1.UnimplementedRuntimeAgentServiceServer{},
		&runtimev1.UnimplementedRuntimeAppServiceServer{},
		newActiveRPCRegistry(nil),
		nil,
	)
	serviceName := runtimev1.RuntimeExternalExecutorService_ServiceDesc.ServiceName
	if _, ok := localAppSrv.GetServiceInfo()[serviceName]; ok {
		t.Fatalf("%s MUST NEVER be registered on localAppGRPCServer", serviceName)
	}
}
