package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"os"
	"path/filepath"
	"testing"
)

func TestONNXImageRecipeBindings(t *testing.T) {
	if os.Getenv("NIMI_LIVE_NORMAL_MODEL") == "" {
		t.Skip("requires the verified ONNX model fixtures")
	}
	for _, tc := range []struct {
		driver ONNXImageDriver
		files  []string
	}{{ONNXImageDriver{}, []string{"NIMI_LIVE_NORMAL_MODEL"}}, {ONNXImageDriver{Hand: true}, []string{"NIMI_LIVE_PALM_MODEL", "NIMI_LIVE_HAND_MODEL"}}} {
		reqs, reason := tc.driver.ProjectRecipeForHost(tc.driver.recipe(), nil, nil, "windows/amd64")
		if reason != 0 || len(reqs) != len(tc.files) {
			t.Fatal("recipe projection", reason)
		}
		var bindings []*runtimev1.ModelAssetExactBinding
		var assets []ModelAssetDescriptor
		for i, env := range tc.files {
			file := os.Getenv(env)
			f, err := os.Open(file)
			if err != nil {
				t.Fatal(err)
			}
			info, err := f.Stat()
			if err != nil {
				t.Fatal(err)
			}
			probe, err := tc.driver.ProbeModelAsset(ModelAssetFormatProbeInput{RelativePath: filepath.Base(file), Entry: true}, f, info.Size())
			f.Close()
			if err != nil {
				t.Fatal(err)
			}
			raw, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			sha := sha256.Sum256(raw)
			b := &runtimev1.ModelAssetExactBinding{RequirementId: reqs[i].RequirementId, ModelAssetId: fmt.Sprintf("asset-%d", i), VerifiedContentId: "verified-" + hex.EncodeToString(sha[:]), EntrySha256: hex.EncodeToString(sha[:])}
			p, reason := tc.driver.ProjectModelAssetBinding(ModelAssetBindingInput{RecipeID: tc.driver.recipe(), Requirement: reqs[i], Binding: b, Entry: ModelAssetFileFact{RelativePath: filepath.Base(file), SizeBytes: info.Size(), FormatProbe: probe}})
			if reason != 0 {
				t.Fatalf("%s model rejected: %v; probe: %.620s", env, reason, probe)
			}
			bindings = append(bindings, b)
			assets = append(assets, p.Descriptor)
		}
		if reason := tc.driver.ValidateCombination(reqs, bindings, assets); reason != 0 {
			t.Fatal(reason)
		}
		assets[0].EntrySHA256 = "changed"
		if tc.driver.ValidateCombination(reqs, bindings, assets) == 0 {
			t.Fatal("accepted changed model identity")
		}
	}
}
