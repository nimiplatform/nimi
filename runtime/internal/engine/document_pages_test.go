package engine

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

func TestDocumentPageProfileRequiresPinnedCPUDependencies(t *testing.T) {
	for _, target := range []string{"windows/amd64", "darwin/arm64"} {
		id, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, target, "cpu")
		if err != nil {
			t.Fatal(err)
		}
		if id.DriverProtocol != capabilitydriver.DocumentProtocol || id.DriverBundleDigest == "" || id.TorchVersion != "" || id.SourceLabel != "document-page-cpu" {
			t.Fatalf("wrong document profile: %+v", id)
		}
		probes, err := pythonDependencyProfileImportProbes(DocumentConsumerID, id)
		if err != nil || !slices.Contains(probes, "tesserocr") || slices.Contains(probes, "torch") {
			t.Fatalf("document OCR CPU environment could not be verified: probes=%v err=%v", probes, err)
		}
	}
	if _, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, "windows/amd64", "cuda"); err == nil {
		t.Fatal("unsupported document backend admitted")
	}
}

func TestDocumentPageRejectsModelChangedAfterAdmission(t *testing.T) {
	target := runtime.GOOS + "/" + runtime.GOARCH
	if target != "windows/amd64" && target != "darwin/arm64" {
		t.Skip("document page execution requires a supported host")
	}
	id, err := ResolvePythonDependencyProfileIdentity(DocumentConsumerID, target, "cpu")
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(t.TempDir(), id.ProfileDigest)
	writePythonDependencyProfileStaticFilesForTest(t, root, DocumentConsumerID, id)
	if err := writePythonDependencyProfileManifest(root, DocumentConsumerID, id); err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(t.TempDir(), "eng.traineddata")
	if err := os.WriteFile(entry, []byte("changed language data"), 0600); err != nil {
		t.Fatal(err)
	}
	digest := strings.Repeat("a", 64)
	plan := &capabilitydriver.DocumentPlan{Contract: "document.ocr", ProfileRoot: root, ProfileDigest: id.ProfileDigest, DriverDigest: id.DriverBundleDigest,
		Binding: capabilitydriver.InvocationExactBinding{AbsolutePath: entry, EntrySHA256: digest, VerifiedContentID: "sha256:" + digest}}
	_, _, err = (DocumentPageHost{}).ExecuteDocumentPage(context.Background(), plan, func() error { return nil })
	if localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("expected model content mismatch before worker launch, got %v", err)
	}
}
