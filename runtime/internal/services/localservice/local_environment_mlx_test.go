package localservice

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func TestBundledMLXSelectionSurvivesSameDialectReplacement(t *testing.T) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		t.Skip("MLX is supplied on Apple Silicon")
	}
	workspace, root := t.TempDir(), t.TempDir()
	t.Setenv("NIMI_SOURCE_RUNTIME_REPO_ROOT", workspace)
	stage := filepath.Join(workspace, ".nimi", "local", "mlx-runner-arm64")
	if err := os.MkdirAll(stage, 0700); err != nil {
		t.Fatal(err)
	}
	runner := filepath.Join(stage, engine.MLXRunnerExecutableName)
	for _, path := range []string{runner, filepath.Join(stage, engine.MLXMetallibFilename)} {
		if err := os.WriteFile(path, []byte("first build"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	selection := localEnvironmentSelectedSourceRecordState{
		RecordID: "selected-mlx", DependencyFamily: localEnvironmentFamilyNativeMLX, DependencyID: engine.MLXDependencyID,
		EnvironmentKey: localEnvironmentKey(localEnvironmentFamilyNativeMLX, engine.MLXDependencyID, "", "darwin/arm64", ""), Version: engine.MLXSelectedSourceVersion,
		SourceKind: localEnvironmentSourceBundled, SelectedConsumers: []string{capabilitydriver.VoxCPMMLXConsumerID},
	}
	first := localEnvironmentSelectedSourceRecordFromStorage(selection, root)
	if err := validateBundledInferenceReceipt(first); err != nil {
		t.Fatal(err)
	}
	stored := localEnvironmentSelectedSourceRecordForStorage(first, root)
	if stored.CanonicalRoot != "" || len(stored.VerifiedArtifacts) != 0 {
		t.Fatal("persisted machine paths for App-owned package")
	}
	if err := os.WriteFile(runner, []byte("next build"), 0700); err != nil {
		t.Fatal(err)
	}
	next := localEnvironmentSelectedSourceRecordFromStorage(stored, root)
	if next.RecordID != first.RecordID || next.Hashes["runner_sha256"] == first.Hashes["runner_sha256"] || next.Hashes["metallib_sha256"] != first.Hashes["metallib_sha256"] {
		t.Fatalf("receipt did not follow the installed supply: %+v", next)
	}
	if !productControlCheckSyncEnvironmentMaterialSupportsRecord(next, nil, nil, root) {
		t.Fatal("Check & Sync rejected current bundled selection")
	}
}
