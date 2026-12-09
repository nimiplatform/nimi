package entrypoint

import (
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

func TestRunProductionDaemonFromArgsRejectsUserSuppliedRuntimeControls(t *testing.T) {
	t.Setenv("NIMI_RUNTIME_GRPC_ADDR", "127.0.0.1:59999")
	err := RunProductionDaemonFromArgs("nimi serve", []string{
		"--grpc-addr=127.0.0.1:59998",
		"--local-state-path=C:\\user-writable-state.json",
	})
	if err == nil {
		t.Fatal("production daemon entrypoint accepted user-controlled startup inputs")
	}
	if !strings.Contains(err.Error(), string(protectedlocal.ReasonProtectedLocalRuntimePrincipalRequired)) {
		t.Fatalf("production startup error = %v, want protected Runtime principal failure", err)
	}
}
