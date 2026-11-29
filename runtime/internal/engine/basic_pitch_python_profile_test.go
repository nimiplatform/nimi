package engine

import (
	"strings"
	"testing"
)

func TestBasicPitchProfilesAreExplicitCPUWithoutTorch(t *testing.T) {
	identity, err := ResolvePythonDependencyProfileIdentity(BasicPitchConsumerID, "darwin/arm64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	if identity.PythonVersion != "3.12.15" || identity.PythonABI != "cp312" || identity.TorchVersion != "" || identity.CUDAABI != "" || identity.SourceLabel != "music-basic-pitch-macos-cpu" {
		t.Fatal("profile selected a different substrate", identity)
	}
	probes, err := pythonDependencyProfileImportProbes(BasicPitchConsumerID, identity)
	if err != nil {
		t.Fatal(err)
	}
	for _, probe := range probes {
		if probe == "torch" || strings.Contains(probe, "tensorflow") {
			t.Fatal("unadmitted backend import", probe)
		}
	}
	files, err := PythonDependencyProfileStaticFiles(BasicPitchConsumerID, identity)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, file := range files {
		found[file.RelativePath] = true
	}
	if !found["basic_pitch_driver.py"] || !found["basic_pitch_decoder.py"] || !found["basic_pitch_LICENSE"] || !found["basic_pitch_NOTICE"] {
		t.Fatal("driver source/attribution incomplete")
	}
	for _, host := range []struct{ platform, plane string }{{"windows/amd64", "cpu"}, {"windows/amd64", "cuda"}, {"darwin/arm64", "cuda"}, {"darwin/arm64", "mps"}, {"darwin/amd64", "cpu"}, {"linux/arm64", "cpu"}} {
		if _, err := ResolvePythonDependencyProfileIdentity(BasicPitchConsumerID, host.platform, host.plane); err == nil {
			t.Fatal("unsupported or retired profile admitted", host)
		}
	}
}

func TestBasicPitchMacProfileProbeRejectsDifferentBackend(t *testing.T) {
	identity, err := ResolvePythonDependencyProfileIdentity(BasicPitchConsumerID, "darwin/arm64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	probe := pythonDependencyProfileProbe{Device: "cpu", Allocation: 1, ONNXRuntimeVersion: "1.31.0", InstalledDistributions: []string{"onnxruntime"}}
	if err := verifyBasicPitchProfileProbe(probe, identity); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*pythonDependencyProfileProbe){
		"different ORT": func(p *pythonDependencyProfileProbe) { p.ONNXRuntimeVersion = "1.21.0" },
		"GPU":           func(p *pythonDependencyProfileProbe) { p.Device = "mps" },
		"Torch":         func(p *pythonDependencyProfileProbe) { p.TorchVersion = "2.8.0" },
		"CUDA":          func(p *pythonDependencyProfileProbe) { p.CUDAABI = "12.8" },
		"no allocation": func(p *pythonDependencyProfileProbe) { p.Allocation = 0 },
	} {
		t.Run(name, func(t *testing.T) {
			bad := probe
			mutate(&bad)
			if err := verifyBasicPitchProfileProbe(bad, identity); err == nil {
				t.Fatal("different composition accepted")
			}
		})
	}
}
