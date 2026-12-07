package engine

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestTextAnnotationProfileIsCPUWithoutTorch(t *testing.T) {
	for _, platform := range []string{"windows/amd64", "darwin/arm64"} {
		identity, err := ResolvePythonDependencyProfileIdentity(TextAnnotationConsumerID, platform, "cpu")
		if err != nil {
			t.Fatal(err)
		}
		if identity.TorchVersion != "" || identity.CUDAABI != "" || identity.TorchWheelIndex != "" || identity.SourceLabel != "text-spacy-cpu" {
			t.Fatalf("NLP profile pulled an unrelated acceleration environment: %+v", identity)
		}
		probes, err := pythonDependencyProfileImportProbes(TextAnnotationConsumerID, identity)
		if err != nil || !slices.Contains(probes, "spacy") || !slices.Contains(probes, "spacy_text_annotation") || slices.Contains(probes, "torch") {
			t.Fatalf("unexpected profile probes: %v, %v", probes, err)
		}
		files, err := PythonDependencyProfileStaticFiles(TextAnnotationConsumerID, identity)
		if err != nil {
			t.Fatal(err)
		}
		var lock string
		for _, file := range files {
			if filepath.Base(file.RelativePath) == "uv.lock" {
				lock = string(file.Content)
			}
		}
		if lock == "" || strings.Contains(lock, "name = \"torch\"") || !strings.Contains(lock, "version = \"3.8.16\"") {
			t.Fatal("NLP profile does not contain its exact independent lock")
		}
		if _, err := ResolvePythonDependencyProfileIdentity(TextAnnotationConsumerID, platform, "cuda"); err == nil {
			t.Fatal("NLP profile admitted an unsupported accelerator")
		}
	}
}

func TestTextAnnotationProfileRejectsDriverDrift(t *testing.T) {
	identity, err := ResolvePythonDependencyProfileIdentity(TextAnnotationConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := materializePythonPipelineServerScript(root, TextAnnotationConsumerID); err != nil {
		t.Fatal(err)
	}
	if err := verifyTextAnnotationDriverBundle(root); err != nil {
		t.Fatal(err)
	}
	root = t.TempDir()
	writePythonDependencyProfileStaticFilesForTest(t, root, TextAnnotationConsumerID, identity)
	if err := verifyTextAnnotationDriverBundle(root); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "spacy_text_annotation.py")
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("changed"), 0o444); err != nil {
		t.Fatal(err)
	}
	if err := verifyTextAnnotationDriverBundle(root); err == nil {
		t.Fatal("changed NLP Driver was accepted")
	}
}

func TestTextAnnotationProfileRequiresCPUExecution(t *testing.T) {
	identity, err := ResolvePythonDependencyProfileIdentity(TextAnnotationConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	probe := pythonDependencyProfileProbe{Device: "cpu", Allocation: 1, InstalledDistributions: []string{"spacy==3.8.16"}}
	if err := verifyTextAnnotationProfileProbe(probe, identity); err != nil {
		t.Fatal(err)
	}
	probe.Allocation = 0
	if err := verifyTextAnnotationProfileProbe(probe, identity); err == nil {
		t.Fatal("profile accepted an unsuccessful CPU allocation")
	}
}

func TestTransformerAnnotationProfileOwnsWindowsCPUContract(t *testing.T) {
	identity, err := ResolvePythonDependencyProfileIdentity(TextAnnotationTrfConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	medium, err := ResolvePythonDependencyProfileIdentity(TextAnnotationConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	if identity.ProfileDigest == medium.ProfileDigest || identity.SourceLabel != "text-spacy-curated-cpu" || identity.TorchVersion != "2.14.1" || identity.AcceleratorPlane != "cpu" {
		t.Fatalf("transformer did not capture an independent CPU Torch profile: %+v", identity)
	}
	probes, err := pythonDependencyProfileImportProbes(TextAnnotationTrfConsumerID, identity)
	if err != nil || !slices.Contains(probes, "spacy_curated_transformers") || !slices.Contains(probes, "torch") {
		t.Fatalf("transformer dependencies are incomplete: %v, %v", probes, err)
	}
	files, err := PythonDependencyProfileStaticFiles(TextAnnotationTrfConsumerID, identity)
	if err != nil || len(files) != 4 {
		t.Fatalf("transformer profile static contents are incomplete: %v, %v", len(files), err)
	}
	for _, request := range []struct{ platform, plane string }{{"windows/amd64", "cuda"}, {"darwin/arm64", "cpu"}} {
		if _, err := ResolvePythonDependencyProfileIdentity(TextAnnotationTrfConsumerID, request.platform, request.plane); err == nil {
			t.Fatalf("unverified transformer host was admitted: %+v", request)
		}
	}
}

func TestSpacyTextAnnotationRemovesConfigSHAPinsAndExact380Pin(t *testing.T) {
	for _, legacyPin := range []string{
		"ec6d73663a9a137377402267eaff233e24aa06ed5079af80caf01566e56e858e", // pragma: allowlist secret -- retired public spaCy config SHA256
		"f32a73529de2ce52c167e4b12479a904c4559dd03942e1359623a0de5eeb097f", // pragma: allowlist secret -- retired public spaCy config SHA256
		"5443fc0518bcd3dbcf52e8c2fc21348e3e88ff99276d5e85e945cced174d6000", // pragma: allowlist secret -- retired public spaCy config SHA256
		"24b1b17065a74a6a3f999dd9c722f5532dc6bb5994b6a7ba5aa4f2ce09d434cc", // pragma: allowlist secret -- retired public spaCy config SHA256
		`!= "3.8.0"`,
	} {
		if strings.Contains(textAnnotationScript, legacyPin) {
			t.Fatalf("spacy_text_annotation.py still contains hardcoded SHA or exact 3.8.0 pin %q", legacyPin)
		}
	}
	for _, requiredCheck := range []string{
		"is_supported_spacy_version",
		"validate_model_structure",
		"spacy-curated-transformers.",
		"curated_transformer",
	} {
		if !strings.Contains(textAnnotationScript, requiredCheck) {
			t.Fatalf("spacy_text_annotation.py lost structural validation marker %q", requiredCheck)
		}
	}
}
