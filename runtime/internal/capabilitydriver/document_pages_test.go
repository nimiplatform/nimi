package capabilitydriver

import (
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestDocumentDriverProjectRecipeForHost(t *testing.T) {
	for _, driver := range []DocumentDriver{LayoutDriver, OCRDriver} {
		for _, platform := range []string{"windows/amd64", "darwin/arm64"} {
			reqs, reason := driver.ProjectRecipeForHost(driver.Recipe, nil, nil, platform)
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 || reqs[0].GetRequirementId() != DocumentSlot {
				t.Fatalf("%s ProjectRecipeForHost(%s) = reqs=%d reason=%v", driver.Contract, platform, len(reqs), reason)
			}
		}
		for _, unsupported := range []string{"linux/amd64", "darwin/amd64", "windows/arm64", ""} {
			if _, reason := driver.ProjectRecipeForHost(driver.Recipe, nil, nil, unsupported); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
				t.Fatalf("%s ProjectRecipeForHost(%q) = %v, want DRIVER_DIALECT_UNSUPPORTED", driver.Contract, unsupported, reason)
			}
		}
	}
}

func TestLayoutDriverValidatesExactModelDigest(t *testing.T) {
	reqs, reason := LayoutDriver.ProjectRecipeForHost(LayoutDriver.Recipe, nil, nil, "darwin/arm64")
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("ProjectRecipeForHost: %v", reason)
	}
	goodBinding := &runtimev1.ModelAssetExactBinding{
		RequirementId:     DocumentSlot,
		ModelAssetId:      "asset-layout",
		VerifiedContentId: "sha256:" + layoutDigest,
		EntrySha256:       layoutDigest,
	}
	proj, reason := LayoutDriver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID:    LayoutDriver.Recipe,
		Requirement: reqs[0],
		Binding:     goodBinding,
		Entry:       ModelAssetFileFact{RelativePath: "doclayout.onnx", SizeBytes: 1024},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || proj.Descriptor.EntrySHA256 != layoutDigest {
		t.Fatalf("valid layout asset rejected: proj=%+v reason=%v", proj, reason)
	}

	wrongDigest := strings.Repeat("b", 64)
	badBinding := &runtimev1.ModelAssetExactBinding{
		RequirementId:     DocumentSlot,
		ModelAssetId:      "asset-layout",
		VerifiedContentId: "sha256:" + wrongDigest,
		EntrySha256:       wrongDigest,
	}
	if _, reason := LayoutDriver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID:    LayoutDriver.Recipe,
		Requirement: reqs[0],
		Binding:     badBinding,
		Entry:       ModelAssetFileFact{RelativePath: "doclayout.onnx", SizeBytes: 1024},
	}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("wrong layout digest reason = %v, want LOCAL_ASSET_INCOMPATIBLE", reason)
	}
	badAsset := proj.Descriptor
	badAsset.EntrySHA256 = wrongDigest
	badAsset.VerifiedContentID = "sha256:" + wrongDigest
	if reason := LayoutDriver.ValidateBinding(reqs[0], badBinding, badAsset); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("ValidateBinding wrong layout digest reason = %v, want LOCAL_ASSET_INCOMPATIBLE", reason)
	}
}

func TestLayoutDriverPlanCapturesNativeORTAndRejectsInvalidSources(t *testing.T) {
	root := t.TempDir()
	modelPath := filepath.Join(root, "doclayout.onnx")
	ortRoot := filepath.Join(root, "ort")
	archiveSHA := strings.Repeat("A", 64)
	librarySHA := strings.Repeat("1", 64)

	validBinding := InvocationExactBinding{
		RequirementID:     DocumentSlot,
		ModelAssetID:      "asset-layout",
		BundleDir:         root,
		AbsolutePath:      modelPath,
		DeclaredFiles:     []string{"doclayout.onnx"},
		VerifiedContentID: "sha256:" + layoutDigest,
		EntrySHA256:       layoutDigest,
	}
	validSource := InvocationExactDependencySource{
		DependencyFamily:       BasicPitchONNXRuntimeDependencyFamily,
		DependencyID:           BasicPitchONNXRuntimeDependencyID,
		ConsumerScope:          DocumentLayoutORTConsumerID,
		SelectedSourceRecordID: "ort-doc-1",
		CanonicalRoot:          ortRoot,
		Version:                BasicPitchONNXRuntimeSelectedVersion,
		Hashes: map[string]string{
			"archive_sha256": archiveSHA,
			"library_sha256": librarySHA,
		},
	}
	spec := &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentLayout{
			DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: "page-1"},
		},
	}

	for _, tc := range []struct {
		platform string
		libName  string
	}{
		{"darwin/arm64", "libonnxruntime.1.31.0.dylib"},
		{"windows/amd64", "onnxruntime.dll"},
	} {
		plan, err := LayoutDriver.Plan(LayoutDriver.Recipe, tc.platform, spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource})
		if err != nil {
			t.Fatalf("LayoutDriver.Plan(%s): %v", tc.platform, err)
		}
		if plan.ORT == nil {
			t.Fatalf("LayoutDriver.Plan(%s) omitted ORT plan", tc.platform)
		}
		if plan.ProfileRoot != "" || plan.ProfileDigest != "" || plan.DriverDigest != "" {
			t.Fatalf("LayoutDriver.Plan(%s) unexpectedly captured Python profile: %+v", tc.platform, plan)
		}
		if plan.ORT.PackageVersion != BasicPitchONNXRuntimeVersion ||
			plan.ORT.APIVersion != BasicPitchONNXRuntimeAPIVersion ||
			plan.ORT.ConsumerID != DocumentLayoutORTConsumerID ||
			plan.ORT.SelectedSourceRecordID != "ort-doc-1" ||
			plan.ORT.PackageRoot != ortRoot ||
			plan.ORT.LibraryPath != filepath.Join(ortRoot, tc.libName) ||
			plan.ORT.ArchiveSHA256 != strings.ToLower(archiveSHA) ||
			plan.ORT.LibrarySHA256 != librarySHA ||
			plan.ORT.ModelPath != modelPath {
			t.Fatalf("LayoutDriver.Plan(%s) ORT = %+v", tc.platform, plan.ORT)
		}
	}

	t.Run("rejects unsupported platform", func(t *testing.T) {
		if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "linux/amd64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource}); err == nil {
			t.Fatal("expected unsupported platform failure")
		}
	})

	t.Run("rejects wrong model sha256", func(t *testing.T) {
		bad := validBinding
		bad.EntrySHA256 = strings.Repeat("c", 64)
		if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{bad}, []InvocationExactDependencySource{validSource}); err == nil {
			t.Fatal("expected layout digest mismatch failure")
		}
	})

	t.Run("rejects wrong consumer scope and python-only source", func(t *testing.T) {
		for _, wrong := range []InvocationExactDependencySource{
			{
				DependencyFamily:       BasicPitchONNXRuntimeDependencyFamily,
				DependencyID:           BasicPitchONNXRuntimeDependencyID,
				ConsumerScope:          BasicPitchONNXRuntimeConsumerID,
				SelectedSourceRecordID: "ort-cpu",
				CanonicalRoot:          ortRoot,
				Version:                BasicPitchONNXRuntimeSelectedVersion,
				Hashes:                 validSource.Hashes,
			},
			{
				DependencyFamily:       "python.package-set",
				ConsumerScope:          DocumentConsumerID,
				SelectedSourceRecordID: "py-doc",
				CanonicalRoot:          ortRoot,
				Version:                strings.Repeat("d", 64),
				Hashes:                 map[string]string{"profile_digest": strings.Repeat("d", 64), "driver_bundle_sha256": strings.Repeat("e", 64)},
			},
		} {
			if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{wrong}); err == nil {
				t.Fatalf("expected failure for wrong source %+v", wrong)
			}
		}
	})

	t.Run("rejects duplicate ORT sources", func(t *testing.T) {
		if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource, validSource}); err == nil {
			t.Fatal("expected failure for ambiguous ORT sources")
		}
	})

	t.Run("rejects non-canonical root, wrong version, or non-hex hashes", func(t *testing.T) {
		badCases := []struct {
			name   string
			mutate func(*InvocationExactDependencySource)
		}{
			{"non-canonical root", func(s *InvocationExactDependencySource) { s.CanonicalRoot = ortRoot + string(filepath.Separator) + "." }},
			{"relative root", func(s *InvocationExactDependencySource) { s.CanonicalRoot = "relative/ort" }},
			{"wrong version", func(s *InvocationExactDependencySource) { s.Version = "release-1.30.0@ort-api-30" }},
			{"short archive hash", func(s *InvocationExactDependencySource) { s.Hashes["archive_sha256"] = strings.Repeat("a", 63) }},
			{"non-hex library hash", func(s *InvocationExactDependencySource) { s.Hashes["library_sha256"] = strings.Repeat("g", 64) }},
			{"missing record id", func(s *InvocationExactDependencySource) { s.SelectedSourceRecordID = "" }},
		}
		for _, tc := range badCases {
			src := validSource
			src.Hashes = map[string]string{"archive_sha256": archiveSHA, "library_sha256": librarySHA}
			tc.mutate(&src)
			if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{src}); err == nil {
				t.Fatalf("case %q: expected error, got nil", tc.name)
			}
		}
	})
}

func TestOCRDriverPlanPreservesPythonCapture(t *testing.T) {
	root := t.TempDir()
	profileDigest := strings.Repeat("a", 64)
	driverDigest := strings.Repeat("b", 64)
	binding := InvocationExactBinding{
		RequirementID:     DocumentSlot,
		ModelAssetID:      "asset-ocr",
		BundleDir:         root,
		AbsolutePath:      filepath.Join(root, "eng.traineddata"),
		VerifiedContentID: "sha256:" + profileDigest,
		EntrySHA256:       profileDigest,
	}
	pySource := InvocationExactDependencySource{
		DependencyFamily:       "python.package-set",
		ConsumerScope:          DocumentConsumerID,
		SelectedSourceRecordID: "py-ocr-1",
		CanonicalRoot:          root,
		Version:                profileDigest,
		Hashes: map[string]string{
			"profile_digest":       profileDigest,
			"driver_bundle_sha256": driverDigest,
		},
	}
	spec := &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "page-2", Languages: []string{"eng"}},
		},
	}
	plan, err := OCRDriver.Plan(OCRDriver.Recipe, "darwin/arm64", spec, []byte("png"), 600, 800, []InvocationExactBinding{binding}, []InvocationExactDependencySource{pySource})
	if err != nil {
		t.Fatalf("OCRDriver.Plan: %v", err)
	}
	if plan.ORT != nil || plan.ProfileRoot != root || plan.ProfileDigest != profileDigest || plan.DriverDigest != driverDigest {
		t.Fatalf("unexpected OCR plan: %+v", plan)
	}
}
