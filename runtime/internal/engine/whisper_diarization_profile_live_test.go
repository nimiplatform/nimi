package engine

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestRetiredSherpaPythonProfilesAreRejected(t *testing.T) {
	for _, retired := range []string{"speech.speaker-encoder.python", "speech.faster-whisper-sherpa.python"} {
		if _, err := ResolvePythonDependencyProfileIdentity(retired, "windows/amd64", "cpu"); err == nil {
			t.Fatalf("retired Python consumer %q must not resolve", retired)
		}
		if _, err := resolvePythonPackageSetManifest(retired); err == nil {
			t.Fatalf("retired Python package-set manifest %q must not resolve", retired)
		}
	}
	// Plain Faster Whisper CPU & CUDA profiles must remain intact.
	for _, plane := range []string{"cpu", "cuda"} {
		identity, err := ResolvePythonDependencyProfileIdentity(capabilitydriver.FasterWhisperCPUConsumerID, "windows/amd64", plane)
		if err != nil {
			t.Fatalf("Faster Whisper %s profile must remain intact: %v", plane, err)
		}
		if identity.ProfileDigest == "" {
			t.Fatalf("Faster Whisper %s profile digest is empty", plane)
		}
	}
}

func TestWhisperDiarizationActualManagedNativeAndCPUProfile(t *testing.T) {
	root := os.Getenv("NIMI_TEST_DIARIZATION_LIVE_ROOT")
	if root == "" {
		t.Skip("isolated live root not supplied")
	}
	if !filepath.IsAbs(root) {
		t.Fatal("live root must be absolute")
	}
	manager, err := NewManager(slog.New(slog.NewTextHandler(io.Discard, nil)), ManagedRoots{Environments: filepath.Join(root, "environments"), Dependencies: filepath.Join(root, "dependencies")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	manager.SetRuntimeWorkRoot(filepath.Join(root, "work"))
	defer func() {
		if err := manager.StopAll(context.Background()); err != nil {
			t.Error(err)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	sherpaStatus, err := manager.EnsureEngineBinaryDependency(ctx, DefaultSherpaONNXConfig())
	if err != nil {
		t.Fatal(err)
	}
	uv, err := manager.EnsureUVToolDependency(ctx)
	if err != nil {
		t.Fatal(err)
	}
	python, err := manager.EnsurePythonRuntimeDependency(ctx, uv.ExecutablePath, "python", ManagedPythonVersion, ManagedPythonVersion)
	if err != nil {
		t.Fatal(err)
	}
	profile, err := manager.EnsurePythonDependencyProfile(ctx, uv.ExecutablePath, python.InterpreterPath, capabilitydriver.FasterWhisperCPUConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyPythonDependencyProfileStaticContent(profile.ProfileRoot, capabilitydriver.FasterWhisperCPUConsumerID, profile.Identity); err != nil {
		t.Fatal(err)
	}
	t.Logf("actual managed native sherpa=%s faster-whisper-cpu=%s", sherpaStatus.BinaryPath, profile.ProfileRoot)
}
