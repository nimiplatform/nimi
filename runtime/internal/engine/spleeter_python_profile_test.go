package engine

import (
	"strings"
	"testing"
)

func TestSpleeterProfileIsExactCPUWithoutTorch(t *testing.T) {
	id, e := ResolvePythonDependencyProfileIdentity(SpleeterConsumerID, "windows/amd64", "cpu")
	if e != nil {
		t.Fatal(e)
	}
	if id.PythonVersion != "3.12.15" || id.SourceLabel != "audio-spleeter-cpu" || id.TorchVersion != "" || id.CUDAABI != "" || id.DriverProtocol != "nimi-spleeter-tf-checkpoint/1" {
		t.Fatalf("wrong profile %+v", id)
	}
	for _, host := range []struct{ os, plane string }{{"windows/amd64", "cuda"}, {"darwin/arm64", "cpu"}} {
		if _, e := ResolvePythonDependencyProfileIdentity(SpleeterConsumerID, host.os, host.plane); e == nil {
			t.Fatal("unsupported host accepted")
		}
	}
	project, _ := pythonDependencyProfileInput(id.SourceLabel, "pyproject.toml")
	lock, _ := pythonDependencyProfileInput(id.SourceLabel, "uv.lock")
	if !strings.Contains(string(project), "tensorflow==2.21.0") || !strings.Contains(string(lock), `name = "tensorflow"`) {
		t.Fatal("Windows CPU runtime must be an explicit frozen dependency, not only the TensorFlow metadata wheel")
	}
	files, e := PythonDependencyProfileStaticFiles(SpleeterConsumerID, id)
	if e != nil {
		t.Fatal(e)
	}
	found := false
	for _, file := range files {
		if file.RelativePath == "spleeter_driver.py" {
			found = true
		}
	}
	if !found {
		t.Fatal("driver not materialized")
	}
	if e := verifySpleeterProfileProbe(pythonDependencyProfileProbe{Device: "cpu", Allocation: 1, TensorFlowVersion: "2.21.0", InstalledDistributions: []string{"tensorflow"}}, id); e != nil {
		t.Fatal(e)
	}
	if e := verifySpleeterProfileProbe(pythonDependencyProfileProbe{Device: "cuda", Allocation: 1, TensorFlowVersion: "2.21.0"}, id); e == nil {
		t.Fatal("wrong probe accepted")
	}
}

func TestSpleeterDriverRemovesOfficialSampleSHALockWhileKeepingStructureValidation(t *testing.T) {
	for _, legacyDigest := range []string{
		"011c96b970c1f56137037924fe1a0f0851369b0ee6692e120aea798615326f48", // pragma: allowlist secret -- retired public Spleeter checkpoint SHA256
		"7747f9fd2c782306dbec1504360fbb645a097a48446f23486c3ff9c89bc11788", // pragma: allowlist secret -- retired public Spleeter checkpoint SHA256
		"3823e0ef50835cca3907c386dc9667a6a9af77b40a20c3ab845a8d6c9592255d", // pragma: allowlist secret -- retired public Spleeter checkpoint SHA256
	} {
		if strings.Contains(spleeterDriver, legacyDigest) {
			t.Fatalf("spleeter_driver.py still contains official sample SHA hardlock %s", legacyDigest)
		}
	}
	for _, requiredCheck := range []string{
		"REQUIRED_CHECKPOINT_FILES",
		"DATA_SHARD_PATTERN",
		"Checkpoint variable set differs",
		"strided_slice_3:0",
	} {
		if !strings.Contains(spleeterDriver, requiredCheck) {
			t.Fatalf("spleeter_driver.py lost structural checkpoint validation marker %q", requiredCheck)
		}
	}
}
