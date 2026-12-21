package localservice

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestInstallManagedDownloadedModelCreatesContentOnlyModelAsset(t *testing.T) {
	svc := newTestService(t)
	modelBytes := validTestGGUF()
	sum := sha256.Sum256(modelBytes)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/Qwen/Qwen3-Embedding-8B-GGUF/resolve/main/Qwen3-Embedding-8B-Q4_K_M.gguf" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(modelBytes)
	}))
	defer func() { server.Close() }()

	svc.hfDownloadBaseURL = server.URL

	record, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID:          "local/qwen3-embedding-8b",
		kind:             runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED,
		capabilities:     []string{"text.embed"},
		engine:           "llama",
		entry:            "Qwen3-Embedding-8B-Q4_K_M.gguf",
		files:            []string{"Qwen3-Embedding-8B-Q4_K_M.gguf"},
		license:          "apache-2.0",
		sourceProvenance: "Qwen/Qwen3-Embedding-8B converted by example-owner",
		repo:             "Qwen/Qwen3-Embedding-8B-GGUF",
		revision:         "main",
		hashes:           map[string]string{"Qwen3-Embedding-8B-Q4_K_M.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	})
	if err != nil {
		t.Fatalf("installManagedDownloadedModel: %v", err)
	}
	if record.GetModelAssetId() == "" || record.GetContentId() == "" {
		t.Fatalf("content-only ModelAsset identity is incomplete: %+v", record)
	}
	if got := record.GetFiles(); len(got) != 1 || got[0].GetRelativePath() != "Qwen3-Embedding-8B-Q4_K_M.gguf" {
		t.Fatalf("record files mismatch: %#v", got)
	}
	if got := record.GetProvenance().GetFields()["license"].GetStringValue(); got != "apache-2.0" {
		t.Fatalf("record license provenance = %q", got)
	}
	if got := record.GetProvenance().GetFields()["source_provenance"].GetStringValue(); got != "Qwen/Qwen3-Embedding-8B converted by example-owner" {
		t.Fatalf("record source provenance = %q", got)
	}

	manifestPath := filepath.Join(svc.modelAssetDirectories[record.GetModelAssetId()], localAssetManifestFileName)
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}
	if bytes.Contains(raw, []byte(`"kind"`)) || !bytes.Contains(raw, []byte(`"model_asset_id"`)) || !bytes.Contains(raw, []byte(`"content_id"`)) || !bytes.Contains(raw, []byte(`"license": "apache-2.0"`)) || !bytes.Contains(raw, []byte(`"source_provenance": "Qwen/Qwen3-Embedding-8B converted by example-owner"`)) {
		t.Fatalf("managed download did not hard-cut to a content-only ModelAsset manifest: %s", string(raw))
	}
	if len(svc.modelAssets) != 1 {
		t.Fatalf("managed download ModelAsset inventory count = %d, want 1", len(svc.modelAssets))
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(manifestPath), "Qwen3-Embedding-8B-Q4_K_M.gguf")); err != nil {
		t.Fatalf("managed embedding file missing: %v", err)
	}
}

func TestManagedWeightsAlternateEntrySurvivesResume(t *testing.T) {
	svc := newTestService(t)
	payload := validTestGGUF()
	sum := sha256.Sum256(payload)
	const entry = "model.gguf"
	const source = "Mainline_Support/model.gguf_file"
	const revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	spec := managedDownloadedModelSpec{
		modelID: "reviewed-model", repo: "owner/model", revision: revision,
		entry: entry, sourceEntry: source, files: []string{entry},
		hashes: map[string]string{entry: "sha256:" + hex.EncodeToString(sum[:])},
		kind:   runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT,
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/owner/model/resolve/"+revision+"/"+source {
			http.NotFound(w, r)
			return
		}
		serveModelWithRange(w, r, payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL
	resumed, err := managedDownloadedModelSpecFromLocalState(localStateManagedDownloadSpec(cloneManagedDownloadedModelSpec(spec)))
	if err != nil {
		t.Fatal(err)
	}
	record, err := svc.installManagedDownloadedModel(context.Background(), resumed)
	if err != nil {
		t.Fatal(err)
	}
	if record.GetEntry() != entry || record.GetContentId() != spec.hashes[entry] {
		t.Fatalf("unexpected installed distribution: entry=%q content=%q", record.GetEntry(), record.GetContentId())
	}
}

func TestManagedDownloadReturnsExistingAssetForEquivalentDistribution(t *testing.T) {
	svc := newTestService(t)
	payload := validTestGGUF()
	sum := sha256.Sum256(payload)
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&requests, 1)
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL
	spec := managedDownloadedModelSpec{
		modelID: "local/duplicate-content", capabilities: []string{"text.embed"}, engine: "llama",
		entry: "model.gguf", files: []string{"model.gguf"}, repo: "owner/repo", revision: "main",
		hashes: map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	}
	first, firstTransfer, err := svc.installManagedDownloadedModelWithTransfer(context.Background(), spec, "")
	if err != nil {
		t.Fatalf("first acquisition: %v", err)
	}
	renamed := spec
	renamed.displayName = "Another display name"
	second, secondTransfer, err := svc.installManagedDownloadedModelWithTransfer(context.Background(), renamed, "")
	if err != nil {
		t.Fatalf("second acquisition: %v", err)
	}
	if first.GetModelAssetId() != second.GetModelAssetId() {
		t.Fatalf("equivalent acquisitions minted independent identities: first=%+v second=%+v", first, second)
	}
	if second.GetDisplayName() != first.GetDisplayName() || second.GetCreatedAt() != first.GetCreatedAt() {
		t.Fatalf("repeat acquisition rewrote the existing asset: first=%+v second=%+v", first, second)
	}
	if got := atomic.LoadInt32(&requests); got != 1 {
		t.Fatalf("payload requests = %d, want exactly one network fetch", got)
	}
	if len(svc.modelAssets) != 1 {
		t.Fatalf("inventory count = %d, want 1", len(svc.modelAssets))
	}
	entries, err := os.ReadDir(filepath.Join(svc.resolvedLocalModelsPath(), "resolved"))
	if err != nil || len(entries) != 1 {
		t.Fatalf("resolved views = %v err=%v, want one", entries, err)
	}
	firstSummary := svc.localTransferSummary(firstTransfer)
	secondSummary := svc.localTransferSummary(secondTransfer)
	if firstSummary.GetDisposition() != runtimev1.LocalTransferDisposition_LOCAL_TRANSFER_DISPOSITION_CREATED || firstSummary.GetAssetId() != first.GetModelAssetId() {
		t.Fatalf("first transfer result = %+v", firstSummary)
	}
	if secondSummary.GetDisposition() != runtimev1.LocalTransferDisposition_LOCAL_TRANSFER_DISPOSITION_REUSED || secondSummary.GetAssetId() != first.GetModelAssetId() {
		t.Fatalf("second transfer result = %+v", secondSummary)
	}
	if secondSummary.GetBytesReceived() != 0 || secondSummary.GetBytesReused() != int64(len(payload)) || secondSummary.GetBytesVerified() != int64(len(payload)) {
		t.Fatalf("reused transfer byte projection = received=%d reused=%d verified=%d", secondSummary.GetBytesReceived(), secondSummary.GetBytesReused(), secondSummary.GetBytesVerified())
	}
	if secondSummary.GetSourceLabel() != "Another display name" || firstSummary.GetSourceLabel() != "local/duplicate-content" {
		t.Fatalf("source labels = first=%q second=%q", firstSummary.GetSourceLabel(), secondSummary.GetSourceLabel())
	}
	if _, err := os.Stat(managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), secondTransfer)); !os.IsNotExist(err) {
		t.Fatalf("reused acquisition created payload staging: %v", err)
	}
}

func TestManagedDownloadDifferentLayoutReusesObjectWithoutFetch(t *testing.T) {
	svc := newTestService(t)
	payload := validTestGGUF()
	sum := sha256.Sum256(payload)
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&requests, 1)
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL
	first, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID: "local/layout-a", capabilities: []string{"text.embed"}, entry: "model.gguf", files: []string{"model.gguf"},
		repo: "owner/repo", revision: "main", hashes: map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	})
	if err != nil {
		t.Fatalf("first acquisition: %v", err)
	}
	second, secondTransfer, err := svc.installManagedDownloadedModelWithTransfer(context.Background(), managedDownloadedModelSpec{
		modelID: "local/layout-b", capabilities: []string{"text.embed"}, entry: "weights/model.gguf", files: []string{"weights/model.gguf"},
		repo: "owner/repo", revision: "main", hashes: map[string]string{"weights/model.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	}, "")
	if err != nil {
		t.Fatalf("second acquisition: %v", err)
	}
	if first.GetModelAssetId() == second.GetModelAssetId() {
		t.Fatal("different layouts were merged into one asset")
	}
	if got := atomic.LoadInt32(&requests); got != 1 {
		t.Fatalf("payload requests = %d, want the second layout to reuse the published object", got)
	}
	summary := svc.localTransferSummary(secondTransfer)
	if summary.GetDisposition() != runtimev1.LocalTransferDisposition_LOCAL_TRANSFER_DISPOSITION_CREATED || summary.GetBytesReceived() != 0 || summary.GetBytesReused() != int64(len(payload)) {
		t.Fatalf("created-with-reuse projection = %+v", summary)
	}
	viewA := filepath.Join(svc.modelAssetDirectories[first.GetModelAssetId()], "model.gguf")
	viewB := filepath.Join(svc.modelAssetDirectories[second.GetModelAssetId()], "weights", "model.gguf")
	identityA, _, err := modelFileIdentityOf(viewA)
	if err != nil {
		t.Fatal(err)
	}
	identityB, _, err := modelFileIdentityOf(viewB)
	if err != nil {
		t.Fatal(err)
	}
	if identityA != identityB {
		t.Fatalf("views do not share one physical object: %s vs %s", identityA, identityB)
	}
}

func TestManagedDownloadFromProtectedDynamicCatalogPlanDoesNotRequireBuiltInDescriptor(t *testing.T) {
	svc := newTestService(t)
	payload := append(validTestGGUF(), []byte("-dynamic-catalog")...)
	sum := sha256.Sum256(payload)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL

	record, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID:           "dynamic.hf.model",
		displayName:       "Dynamic HF Model",
		catalogAssetID:    "hf_dynamic_item",
		catalogTemplateID: "",
		capabilities:      []string{"text.generate"},
		entry:             "model.gguf",
		files:             []string{"model.gguf"},
		license:           "apache-2.0",
		repo:              "dynamic/repo",
		revision:          "main",
		hashes:            map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	})
	if err != nil {
		t.Fatalf("dynamic protected acquisition: %v", err)
	}
	if record.GetModelAssetId() == "" || record.GetContentId() == "" {
		t.Fatalf("dynamic protected acquisition returned incomplete ModelAsset: %+v", record)
	}
	snapshot, diagnostics, rewriteRequired, err := loadLocalStateSnapshotIsolated(svc.stateStorePath)
	if err != nil {
		t.Fatalf("reload completed dynamic transfer state: %v", err)
	}
	if len(diagnostics) != 0 || rewriteRequired || len(snapshot.Transfers) != 1 {
		t.Fatalf("completed dynamic transfer was not restart-safe: transfers=%d diagnostics=%d rewrite=%t", len(snapshot.Transfers), len(diagnostics), rewriteRequired)
	}
	if snapshot.Transfers[0].State != localTransferStateCompleted || snapshot.Transfers[0].ManagedDownloadSpec != nil {
		t.Fatalf("completed dynamic transfer retained active execution spec: %+v", snapshot.Transfers[0])
	}
}

func TestManagedDownloadDoesNotStartHTTPBeforeDurableTransferCapture(t *testing.T) {
	svc := newTestService(t)
	payload := validTestGGUF()
	sum := sha256.Sum256(payload)
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&requests, 1)
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL
	// An existing directory cannot be atomically replaced by the state file.
	// This exercises the production persistence failure before any HTTP effect.
	svc.stateStorePath = t.TempDir()

	_, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID:      "dynamic.capture.failure",
		capabilities: []string{"text.generate"},
		entry:        "model.gguf",
		files:        []string{"model.gguf"},
		repo:         "dynamic/repo",
		revision:     "main",
		hashes:       map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	})
	if err == nil {
		t.Fatal("managed download started without durable transfer capture")
	}
	if got := atomic.LoadInt32(&requests); got != 0 {
		t.Fatalf("HTTP requests before durable transfer capture = %d, want 0", got)
	}
	if len(svc.transfers) != 0 || len(svc.managedModelDownloadSpecs) != 0 {
		t.Fatalf("failed durable capture retained transfer state: transfers=%d specs=%d", len(svc.transfers), len(svc.managedModelDownloadSpecs))
	}
}

func TestLocalModelDownloadRetryPolicyMatchesAuthority(t *testing.T) {
	want := []time.Duration{
		300 * time.Millisecond,
		1 * time.Second,
		5 * time.Second,
		15 * time.Second,
		30 * time.Second,
		60 * time.Second,
		120 * time.Second,
		180 * time.Second,
	}
	if localModelDownloadMaxAttempts != len(want)+1 {
		t.Fatalf("max attempts = %d, want one initial plus %d retries", localModelDownloadMaxAttempts, len(want))
	}
	if len(localModelDownloadRetryDelays) != len(want) {
		t.Fatalf("retry delay count = %d, want %d", len(localModelDownloadRetryDelays), len(want))
	}
	for index := range want {
		if localModelDownloadRetryDelays[index] != want[index] {
			t.Fatalf("retry delay %d = %s, want %s", index, localModelDownloadRetryDelays[index], want[index])
		}
	}
}

// TestInstallManagedDownloadedModelStagesUnderConfiguredModelsRoot is the
// regression guard for the e2e download-root bug: a managed bundle install
// stages and activates under the single config-sourced runtime models root
// (`resolveLocalModelsPath(s.localModelsPath)` → `<dataRootRef>/models`), at the
// canonical per-acquisition `resolved/` custody — never a relative directory
// rooted at the Runtime process CWD and never a shared content directory.
func TestInstallManagedDownloadedModelStagesUnderConfiguredModelsRoot(t *testing.T) {
	svc := newTestService(t)
	modelBytes := validTestGGUF()
	sum := sha256.Sum256(modelBytes)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/Qwen/Qwen3-Embedding-8B-GGUF/resolve/main/Qwen3-Embedding-8B-Q4_K_M.gguf" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(modelBytes)
	}))
	defer func() { server.Close() }()
	svc.hfDownloadBaseURL = server.URL

	modelsRoot := svc.resolvedLocalModelsPath()

	record, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID:      "local/qwen3-embedding-8b",
		kind:         runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED,
		capabilities: []string{"text.embed"},
		engine:       "llama",
		entry:        "Qwen3-Embedding-8B-Q4_K_M.gguf",
		files:        []string{"Qwen3-Embedding-8B-Q4_K_M.gguf"},
		license:      "apache-2.0",
		repo:         "Qwen/Qwen3-Embedding-8B-GGUF",
		revision:     "main",
		hashes:       map[string]string{"Qwen3-Embedding-8B-Q4_K_M.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	})
	if err != nil {
		t.Fatalf("installManagedDownloadedModel: %v", err)
	}
	if record.GetModelAssetId() == "" {
		t.Fatal("installed record missing ModelAsset id")
	}

	// Each acquisition owns a distinct resolved directory under the configured
	// models root; duplicate content never reuses another ModelAsset directory.
	gotAsset := filepath.Join(svc.modelAssetDirectories[record.GetModelAssetId()], "Qwen3-Embedding-8B-Q4_K_M.gguf")
	if _, err := os.Stat(gotAsset); err != nil {
		t.Fatalf("managed model file not staged under the configured models root %q: %v", modelsRoot, err)
	}
	if !strings.HasPrefix(gotAsset, modelsRoot) {
		t.Fatalf("managed model file %q is not under the configured models root %q", gotAsset, modelsRoot)
	}
}

// TestResolveManagedBundleModelsRootFailsClosed asserts a managed bundle install
// never resolves an empty or relative models root. With no resolved runtime
// models root the resolver fails closed with a typed reason code rather than
// staging a relative `resolved/` into the runtime process CWD; an absolute
// config-sourced models root resolves through unchanged.
func TestResolveManagedBundleModelsRootFailsClosed(t *testing.T) {
	svc := newTestService(t)

	// An unresolved runtime models root (no dataRootRef in config) fails closed.
	svc.localModelsPath = ""
	if _, err := svc.resolveManagedBundleModelsRoot(); err == nil {
		t.Fatal("expected an empty models root to fail closed")
	} else if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected FailedPrecondition for an empty models root, got %v", err)
	}

	// A relative configured models root is a fail-close condition, not a
	// CWD-relative default.
	svc.localModelsPath = "relative/nimi-data/models"
	if _, err := svc.resolveManagedBundleModelsRoot(); err == nil {
		t.Fatal("expected a relative models root to fail closed")
	} else if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected FailedPrecondition for a relative models root, got %v", err)
	}

	// An absolute config-sourced models root resolves through unchanged.
	absoluteRoot := filepath.Join(t.TempDir(), "models")
	svc.localModelsPath = absoluteRoot
	root, err := svc.resolveManagedBundleModelsRoot()
	if err != nil {
		t.Fatalf("resolveManagedBundleModelsRoot for an absolute models root: %v", err)
	}
	if root != absoluteRoot {
		t.Fatalf("resolved models root = %q, want %q", root, absoluteRoot)
	}
}

func TestInstallManagedDownloadedModelRequiresExpectedHash(t *testing.T) {
	svc := newTestService(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(validTestGGUF())
	}))
	defer func() { server.Close() }()

	svc.hfDownloadBaseURL = server.URL

	_, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID:      "local/qwen3-embedding-8b",
		kind:         runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED,
		capabilities: []string{"text.embed"},
		engine:       "llama",
		entry:        "Qwen3-Embedding-8B-Q4_K_M.gguf",
		files:        []string{"Qwen3-Embedding-8B-Q4_K_M.gguf"},
		license:      "apache-2.0",
		repo:         "Qwen/Qwen3-Embedding-8B-GGUF",
		revision:     "main",
		hashes:       map[string]string{},
	})
	if err == nil {
		t.Fatal("expected managed download without expected hash to fail")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_LOCAL_MANIFEST_INVALID {
		t.Fatalf("expected missing expected hash error, got %v", err)
	}
}

// TestDownloadManagedModelFileRetriesMidStreamDrop is the model-path regression
// guard for the fresh-install gemma download bug: a 5 GB GGUF download dropped
// mid-stream with `unexpected EOF`. The model path now delegates to the shared
// filedownload core, so a mid-stream connection drop is auto-retried with an
// HTTP Range resume and completes with the correct sha256 — exercised end to
// end through downloadManagedModelFile so the transfer-progress projection is
// driven by the same path.
func TestDownloadManagedModelFileRetriesMidStreamDrop(t *testing.T) {
	svc := newTestService(t)
	modelBytes := validTestGGUF()
	sum := sha256.Sum256(modelBytes)
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/Qwen/Qwen3-Embedding-8B-GGUF/resolve/main/model.gguf" {
			http.NotFound(w, r)
			return
		}
		if atomic.AddInt32(&requests, 1) == 1 {
			w.Header().Set("Content-Length", strconv.Itoa(len(modelBytes)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(modelBytes[:len(modelBytes)/2])
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			hijacker, ok := w.(http.Hijacker)
			if !ok {
				t.Errorf("expected hijacker support")
				return
			}
			conn, _, err := hijacker.Hijack()
			if err != nil {
				t.Errorf("hijack: %v", err)
				return
			}
			_ = conn.Close()
			return
		}
		serveModelWithRange(w, r, modelBytes)
	}))
	defer func() { server.Close() }()
	svc.hfDownloadBaseURL = server.URL

	transfer := svc.newLocalTransfer(localTransferKindDownload, localTransferMutation{
		ModelID: "local/qwen3-embedding-8b",
		Phase:   "download",
		State:   localTransferStateRunning,
	})
	targetPath := filepath.Join(t.TempDir(), "model.gguf")
	hash, err := svc.downloadManagedModelFile(
		context.Background(),
		transfer.GetInstallSessionId(),
		managedDownloadedModelSpec{repo: "Qwen/Qwen3-Embedding-8B-GGUF", revision: "main", hashes: map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(sum[:])}},
		"model.gguf",
		targetPath,
		0,
		int64(len(modelBytes)),
		int64(len(modelBytes)),
		true,
	)
	if err != nil {
		t.Fatalf("downloadManagedModelFile: %v", err)
	}
	if hash != hex.EncodeToString(sum[:]) {
		t.Fatalf("model hash mismatch: got=%s want=%s", hash, hex.EncodeToString(sum[:]))
	}
	if got := atomic.LoadInt32(&requests); got < 2 {
		t.Fatalf("expected a retry after the mid-stream drop, got %d requests", got)
	}
	got, err := os.ReadFile(targetPath)
	if err != nil {
		t.Fatalf("read downloaded model: %v", err)
	}
	if string(got) != string(modelBytes) {
		t.Fatalf("downloaded model contents mismatch: got %d bytes want %d", len(got), len(modelBytes))
	}
}

func serveModelWithRange(w http.ResponseWriter, r *http.Request, payload []byte) {
	rangeHeader := strings.TrimSpace(r.Header.Get("Range"))
	if rangeHeader == "" {
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload)
		return
	}
	startToken := strings.TrimSuffix(strings.TrimPrefix(rangeHeader, "bytes="), "-")
	start, err := strconv.Atoi(startToken)
	if err != nil || start < 0 || start > len(payload) {
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return
	}
	w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(payload)-1, len(payload)))
	w.Header().Set("Content-Length", strconv.Itoa(len(payload)-start))
	w.WriteHeader(http.StatusPartialContent)
	_, _ = w.Write(payload[start:])
}

func TestManagedModelDownloadShutdownRestoresPausedWithStaging(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.shutdown-resume"
	payload := []byte(strings.Repeat("shutdown-resume-payload", 4096))
	sum := sha256.Sum256(payload)
	requestStarted := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload[:4096])
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		close(requestStarted)
		<-r.Context().Done()
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL

	shutdownCtx, shutdownSignal := rpcctx.WithShutdownSignal(context.Background())
	ctx, cancel := context.WithCancel(shutdownCtx)
	go func() {
		<-requestStarted
		time.Sleep(100 * time.Millisecond)
		shutdownSignal.MarkServerShutdown()
		cancel()
	}()
	_, err := svc.installManagedDownloadedModel(ctx, managedDownloadFailureSpec(modelID, hex.EncodeToString(sum[:])))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("shutdown download error = %v, want context.Canceled", err)
	}

	transfer := transferForAssetForTest(t, svc, modelID)
	stageDir := managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), transfer.GetInstallSessionId())
	if !pathWithinBase(filepath.Join(svc.resolvedLocalModelsPath(), "quarantine", "downloads"), stageDir, false) {
		t.Fatalf("download staging escaped the exact resolved/quarantine models topology: %s", stageDir)
	}
	partialPath := filepath.Join(stageDir, "model.bin.download")
	beforeRestart, err := os.ReadFile(partialPath)
	if err != nil || len(beforeRestart) == 0 {
		t.Fatalf("shutdown partial before restart = %d bytes, err=%v", len(beforeRestart), err)
	}
	if transfer.GetState() != localTransferStatePaused || transfer.GetReasonCode() != localTransferInterruptionReason || !transfer.GetRetryable() {
		t.Fatalf("shutdown transfer = %+v, want paused/retryable interruption", transfer)
	}
	// Also model a hard stop after the last running snapshot was persisted: the
	// restore path, rather than the cancellation handler, must heal it to paused.
	if residual, persistErr := svc.mutateLocalTransfer(transfer.GetInstallSessionId(), true, func(summary *runtimev1.LocalTransferSessionSummary) {
		summary.State = localTransferStateRunning
		summary.Message = "downloading model.bin"
		summary.ReasonCode = ""
		summary.Retryable = false
	}); residual == nil || persistErr != nil {
		t.Fatalf("failed to persist residual running transfer: summary=%+v err=%v", residual, persistErr)
	}

	statePath := svc.stateStorePath
	modelsRoot := svc.resolvedLocalModelsPath()
	runtimeRoot := svc.runtimeDataRoot
	logger := svc.logger
	svc.Close()
	restored, err := NewWithProductControlDataRoot(logger, nil, statePath, 0, modelsRoot, runtimeRoot)
	if err != nil {
		t.Fatalf("restore local service: %v", err)
	}
	defer restored.Close()
	restoredTransfer := restored.localTransferSummary(transfer.GetInstallSessionId())
	if restoredTransfer.GetState() != localTransferStatePaused || restoredTransfer.GetReasonCode() != localTransferInterruptionReason || !restoredTransfer.GetRetryable() {
		t.Fatalf("restored transfer = %+v, want paused/retryable interruption", restoredTransfer)
	}
	afterRestart, err := os.ReadFile(partialPath)
	if err != nil || !bytes.Equal(afterRestart, beforeRestart) {
		t.Fatalf("restored staging changed: before=%d after=%d err=%v", len(beforeRestart), len(afterRestart), err)
	}
	if _, err := restored.CancelLocalTransfer(context.Background(), &runtimev1.CancelLocalTransferRequest{InstallSessionId: transfer.GetInstallSessionId()}); err != nil {
		t.Fatalf("cancel restored transfer: %v", err)
	}
	if _, err := os.Stat(stageDir); !os.IsNotExist(err) {
		t.Fatalf("cancel restored transfer retained staging: %s err=%v", stageDir, err)
	}
}

func TestPausedManagedModelDownloadStaysPausedWhenInstallCallIsCanceled(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.paused-call-cancel"
	payload := append(validTestGGUF(), []byte(strings.Repeat("paused-call-cancel-payload", 4096))...)
	sum := sha256.Sum256(payload)
	requestStarted := make(chan struct{})
	var requests int32
	var rangeStart int64 = -1
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempt := atomic.AddInt32(&requests, 1)
		if attempt > 1 {
			if rangeHeader := strings.TrimSpace(r.Header.Get("Range")); rangeHeader != "" {
				startToken := strings.TrimSuffix(strings.TrimPrefix(rangeHeader, "bytes="), "-")
				if start, parseErr := strconv.ParseInt(startToken, 10, 64); parseErr == nil {
					atomic.StoreInt64(&rangeStart, start)
				}
			}
			serveModelWithRange(w, r, payload)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload[:4096])
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		close(requestStarted)
		<-r.Context().Done()
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := svc.installManagedDownloadedModel(ctx, managedDownloadFailureSpec(modelID, hex.EncodeToString(sum[:])))
		done <- err
	}()
	<-requestStarted
	transfer := awaitTransferBytesForTest(t, svc, modelID)
	if _, err := svc.PauseLocalTransfer(context.Background(), &runtimev1.PauseLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	}); err != nil {
		t.Fatalf("pause managed download: %v", err)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel paused install call error = %v, want context.Canceled", err)
	}

	paused := svc.localTransferSummary(transfer.GetInstallSessionId())
	if paused.GetState() != localTransferStatePaused || !paused.GetRetryable() {
		t.Fatalf("paused transfer after install call cancellation = %+v, want paused/retryable", paused)
	}
	response, err := svc.ResumeLocalTransfer(context.Background(), &runtimev1.ResumeLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	})
	if err != nil {
		t.Fatalf("resume paused transfer after install call cancellation: %v", err)
	}
	if response.GetTransfer().GetState() != localTransferStateRunning {
		t.Fatalf("resumed transfer = %+v, want running", response.GetTransfer())
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if summary := svc.localTransferSummary(transfer.GetInstallSessionId()); summary.GetState() == localTransferStateCompleted {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	completed := svc.localTransferSummary(transfer.GetInstallSessionId())
	if completed.GetState() != localTransferStateCompleted {
		t.Fatalf("resumed transfer did not complete: %+v", completed)
	}
	if got := atomic.LoadInt64(&rangeStart); got != paused.GetBytesReceived() {
		t.Fatalf("resumed transfer Range start = %d, want durable prefix %d", got, paused.GetBytesReceived())
	}
}

func TestResumeRestoredDynamicHFDownloadUsesDurableTransferSpec(t *testing.T) {
	svc := newTestService(t)
	modelID := "dynamic.hf.resume"
	payload := append(validTestGGUF(), []byte("-dynamic-resume")...)
	sum := sha256.Sum256(payload)
	prefixLen := len(payload) / 3
	requestStarted := make(chan struct{})
	var requests int32
	var rangeStart int64 = -1
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempt := atomic.AddInt32(&requests, 1)
		if attempt == 1 {
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(payload[:prefixLen])
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			close(requestStarted)
			<-r.Context().Done()
			return
		}
		if rangeHeader := strings.TrimSpace(r.Header.Get("Range")); rangeHeader != "" {
			startToken := strings.TrimSuffix(strings.TrimPrefix(rangeHeader, "bytes="), "-")
			if start, parseErr := strconv.ParseInt(startToken, 10, 64); parseErr == nil {
				atomic.StoreInt64(&rangeStart, start)
			}
		}
		serveModelWithRange(w, r, payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL
	spec := managedDownloadedModelSpec{
		modelID:        modelID,
		displayName:    "Dynamic Resume",
		catalogAssetID: "hf_dynamic_resume",
		capabilities:   []string{"text.generate"},
		entry:          "model.gguf",
		files:          []string{"model.gguf"},
		license:        "apache-2.0",
		repo:           "dynamic/repo",
		revision:       "main",
		hashes:         map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(sum[:])},
	}

	shutdownCtx, shutdownSignal := rpcctx.WithShutdownSignal(context.Background())
	ctx, cancel := context.WithCancel(shutdownCtx)
	go func() {
		<-requestStarted
		time.Sleep(100 * time.Millisecond)
		shutdownSignal.MarkServerShutdown()
		cancel()
	}()
	if _, err := svc.installManagedDownloadedModel(ctx, spec); !errors.Is(err, context.Canceled) {
		t.Fatalf("interrupted dynamic download error = %v, want context.Canceled", err)
	}
	transfer := transferForAssetForTest(t, svc, modelID)
	statePath := svc.stateStorePath
	modelsRoot := svc.resolvedLocalModelsPath()
	runtimeRoot := svc.runtimeDataRoot
	logger := svc.logger
	svc.Close()

	restored, err := NewWithProductControlDataRoot(logger, nil, statePath, 0, modelsRoot, runtimeRoot)
	if err != nil {
		t.Fatalf("restore local service: %v", err)
	}
	defer restored.Close()
	restored.hfDownloadBaseURL = server.URL
	if runtime.GOOS != "windows" && os.Getuid() != 0 {
		probe := filepath.Join(modelsRoot, modelObjectsSubtree)
		if err := os.MkdirAll(probe, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(probe, 0500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(probe, 0700) })
		request := &runtimev1.ResumeLocalTransferRequest{InstallSessionId: transfer.GetInstallSessionId()}
		if _, err := restored.ResumeLocalTransfer(context.Background(), request); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) && restored.localTransferSummary(request.InstallSessionId).GetState() != localTransferStateFailed {
			time.Sleep(5 * time.Millisecond)
		}
		failed := restored.localTransferSummary(request.InstallSessionId)
		if !failed.GetRetryable() || failed.GetReasonCode() != runtimev1.ReasonCode_AI_LOCAL_MODEL_STORAGE_PERMISSION_DENIED.String() {
			t.Fatalf("permission failure lost retry or diagnosis: %+v", failed)
		}
		if err := os.Chmod(probe, 0700); err != nil {
			t.Fatal(err)
		}
	}
	response, err := restored.ResumeLocalTransfer(context.Background(), &runtimev1.ResumeLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	})
	if err != nil {
		t.Fatalf("ResumeLocalTransfer dynamic HF: %v", err)
	}
	if response.GetTransfer().GetState() != localTransferStateRunning {
		t.Fatalf("dynamic resume state = %q, want running", response.GetTransfer().GetState())
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if summary := restored.localTransferSummary(transfer.GetInstallSessionId()); summary.GetState() == localTransferStateCompleted {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	completed := restored.localTransferSummary(transfer.GetInstallSessionId())
	if completed.GetState() != localTransferStateCompleted {
		t.Fatalf("dynamic resumed transfer did not complete: %+v", completed)
	}
	if got := atomic.LoadInt64(&rangeStart); got != int64(prefixLen) {
		t.Fatalf("dynamic resume Range start = %d, want %d", got, prefixLen)
	}
	if len(restored.modelAssets) != 1 {
		t.Fatalf("dynamic resumed ModelAsset inventory count = %d, want 1", len(restored.modelAssets))
	}
}

func TestManagedModelResumeVerifiesCompleteStagingBeforePublish(t *testing.T) {
	for _, files := range [][]string{{"a.bin"}, {"a.bin", "b.bin"}} {
		t.Run(strings.Join(files, "+"), func(t *testing.T) {
			svc := newTestService(t)
			payloads := map[string][]byte{"a.bin": []byte("complete model weights"), "b.bin": []byte("other data")}
			spec := managedDownloadedModelSpec{
				modelID: "local.test.resume", capabilities: []string{"audio.synthesize"},
				entry: files[0], files: files, repo: "test/resume", revision: "main",
				hashes: make(map[string]string),
			}
			for _, name := range files {
				spec.totalSizeBytes += int64(len(payloads[name]))
				spec.hashes[name] = fmt.Sprintf("sha256:%x", sha256.Sum256(payloads[name]))
			}
			transfer, err := svc.newManagedModelDownloadTransfer(localTransferMutation{
				ModelID: spec.modelID, Phase: "download", State: localTransferStateRunning,
			}, spec)
			if err != nil {
				t.Fatal(err)
			}
			id := transfer.GetInstallSessionId()
			dir := managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), id)
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			for _, name := range files {
				if err := os.WriteFile(filepath.Join(dir, name+".download"), payloads[name], 0o600); err != nil {
					t.Fatal(err)
				}
			}
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if len(files) == 1 || filepath.Base(r.URL.Path) != "a.bin" || r.Header.Get("Range") != fmt.Sprintf("bytes=%d-", len(payloads["a.bin"])) {
					t.Errorf("unexpected request for retained bytes: %s %s", r.URL.Path, r.Header.Get("Range"))
				}
				w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			}))
			defer server.Close()
			svc.hfDownloadBaseURL = server.URL
			record, _, err := svc.installManagedDownloadedModelWithTransfer(t.Context(), spec, id)
			if err != nil || len(record.GetFiles()) != len(files) || requests.Load() != int32(len(files)-1) {
				t.Fatalf("resume: %v files=%d requests=%d", err, len(record.GetFiles()), requests.Load())
			}
			for _, name := range files {
				data, err := os.ReadFile(filepath.Join(svc.modelAssetDirectories[record.GetModelAssetId()], name))
				if err != nil || !bytes.Equal(data, payloads[name]) {
					t.Fatalf("published content mismatch for %q: %v", name, err)
				}
			}
		})
	}
}

func TestResumeRestoredMultiFileDownloadSkipsCompletedFilesAndKeepsAggregateProgress(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.multi-file-resume"
	fileA := []byte("already-complete-file-a")
	fileB := []byte(strings.Repeat("resumable-file-b", 128))
	hashA := sha256.Sum256(fileA)
	hashB := sha256.Sum256(fileB)
	prefixLen := len(fileB) / 3
	bundleTotal := int64(len(fileA) + len(fileB))
	spec := managedDownloadedModelSpec{
		modelID:        modelID,
		displayName:    "Multi-file resume",
		capabilities:   []string{"audio.synthesize"},
		entry:          "a.bin",
		files:          []string{"a.bin", "b.bin"},
		license:        "test",
		repo:           "test/multi-file-resume",
		revision:       "main",
		totalSizeBytes: bundleTotal,
		hashes: map[string]string{
			"a.bin": "sha256:" + hex.EncodeToString(hashA[:]),
			"b.bin": "sha256:" + hex.EncodeToString(hashB[:]),
		},
	}
	transfer, err := svc.newManagedModelDownloadTransfer(localTransferMutation{
		ModelID:       modelID,
		Phase:         "download",
		State:         localTransferStateRunning,
		BytesReceived: 0,
		Message:       "downloading multi-file bundle",
	}, spec)
	if err != nil {
		t.Fatalf("capture multi-file transfer: %v", err)
	}
	stageDir := managedModelDownloadStageDir(
		svc.resolvedLocalModelsPath(),
		transfer.GetInstallSessionId(),
	)
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stageDir, "a.bin"), fileA, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stageDir, "b.bin.download"), fileB[:prefixLen], 0o600); err != nil {
		t.Fatal(err)
	}
	statePath := svc.stateStorePath
	modelsRoot := svc.resolvedLocalModelsPath()
	runtimeRoot := svc.runtimeDataRoot
	logger := svc.logger
	svc.Close()

	restored, err := NewWithProductControlDataRoot(logger, nil, statePath, 0, modelsRoot, runtimeRoot)
	if err != nil {
		t.Fatalf("restore multi-file transfer: %v", err)
	}
	defer restored.Close()
	restored.mu.RLock()
	restoredTotal := restored.managedModelDownloadSpecs[transfer.GetInstallSessionId()].totalSizeBytes
	restored.mu.RUnlock()
	if restoredTotal != bundleTotal {
		t.Fatalf("restored managed download spec total=%d, want %d", restoredTotal, bundleTotal)
	}
	var fileARequests int32
	var fileBRangeStart int64 = -1
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch filepath.Base(r.URL.Path) {
		case "a.bin":
			atomic.AddInt32(&fileARequests, 1)
			serveModelWithRange(w, r, fileA)
		case "b.bin":
			if raw := strings.TrimSpace(r.Header.Get("Range")); raw != "" {
				startToken := strings.TrimSuffix(strings.TrimPrefix(raw, "bytes="), "-")
				if start, parseErr := strconv.ParseInt(startToken, 10, 64); parseErr == nil {
					atomic.StoreInt64(&fileBRangeStart, start)
				}
			}
			serveModelWithRange(w, r, fileB)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	restored.hfDownloadBaseURL = server.URL
	restored.modelDownloadMaxAttempts = 1

	restored.mu.Lock()
	subscriberID, updates := restored.addTransferSubscriberLocked()
	restored.mu.Unlock()
	defer restored.removeTransferSubscriber(subscriberID)

	response, err := restored.ResumeLocalTransfer(context.Background(), &runtimev1.ResumeLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	})
	if err != nil {
		t.Fatalf("resume multi-file transfer: %v", err)
	}
	stagedBeforeResume := int64(len(fileA) + prefixLen)
	if response.GetTransfer().GetBytesReceived() != stagedBeforeResume || response.GetTransfer().GetBytesTotal() != bundleTotal {
		t.Fatalf("resume projection = received=%d total=%d, want %d/%d",
			response.GetTransfer().GetBytesReceived(), response.GetTransfer().GetBytesTotal(), stagedBeforeResume, bundleTotal)
	}

	deadline := time.After(5 * time.Second)
	for {
		select {
		case event := <-updates:
			if event == nil {
				t.Fatal("multi-file progress stream closed before terminal event")
			}
			if event.GetPhase() == "download" && event.GetState() == localTransferStateRunning {
				if event.GetBytesReceived() < stagedBeforeResume {
					t.Fatalf("multi-file progress regressed to %d below staged prefix %d", event.GetBytesReceived(), stagedBeforeResume)
				}
				if event.GetBytesTotal() != bundleTotal {
					t.Fatalf("multi-file progress total = %d, want bundle total %d", event.GetBytesTotal(), bundleTotal)
				}
			}
			if event.GetDone() {
				if !event.GetSuccess() {
					t.Fatalf("multi-file resume terminal event = %+v", event)
				}
				goto completed
			}
		case <-deadline:
			t.Fatal("multi-file resume did not complete")
		}
	}

completed:
	if got := atomic.LoadInt32(&fileARequests); got != 0 {
		t.Fatalf("completed file A was downloaded %d times", got)
	}
	if got := atomic.LoadInt64(&fileBRangeStart); got != int64(prefixLen) {
		t.Fatalf("file B Range start = %d, want %d", got, prefixLen)
	}
}

func TestResumeRestoredDownloadPersistenceFailureStartsNoWorker(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.resume-persist-failure"
	payload := []byte("resume persistence failure")
	digest := sha256.Sum256(payload)
	spec := managedDownloadedModelSpec{
		modelID:      modelID,
		displayName:  "Resume persistence failure",
		capabilities: []string{"text.generate"},
		entry:        "model.bin",
		files:        []string{"model.bin"},
		license:      "test",
		repo:         "test/resume-persist-failure",
		revision:     "main",
		hashes:       map[string]string{"model.bin": "sha256:" + hex.EncodeToString(digest[:])},
	}
	transfer, err := svc.newManagedModelDownloadTransfer(localTransferMutation{
		ModelID:    modelID,
		Phase:      "download",
		State:      localTransferStateRunning,
		BytesTotal: int64(len(payload)),
	}, spec)
	if err != nil {
		t.Fatalf("capture restored transfer: %v", err)
	}
	statePath := svc.stateStorePath
	modelsRoot := svc.resolvedLocalModelsPath()
	runtimeRoot := svc.runtimeDataRoot
	logger := svc.logger
	svc.Close()

	restored, err := NewWithProductControlDataRoot(logger, nil, statePath, 0, modelsRoot, runtimeRoot)
	if err != nil {
		t.Fatalf("restore transfer: %v", err)
	}
	defer restored.Close()
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		serveModelWithRange(w, r, payload)
	}))
	defer server.Close()
	restored.hfDownloadBaseURL = server.URL
	restored.modelDownloadMaxAttempts = 1
	restored.stateStorePath = t.TempDir()

	response, err := restored.ResumeLocalTransfer(context.Background(), &runtimev1.ResumeLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	})
	if status.Code(err) != codes.Unavailable || response != nil {
		t.Fatalf("restored resume persistence failure response=%+v err=%v", response, err)
	}
	time.Sleep(50 * time.Millisecond)
	if got := atomic.LoadInt32(&requests); got != 0 {
		t.Fatalf("restored resume started %d HTTP requests before durable running state", got)
	}
	if summary := restored.localTransferSummary(transfer.GetInstallSessionId()); summary.GetState() != localTransferStatePaused {
		t.Fatalf("restored resume persistence failure changed summary: %+v", summary)
	}
}

func TestManagedDownloadCompletionPersistenceFailurePublishesNoModelAsset(t *testing.T) {
	svc := newTestService(t)
	payload := validTestGGUF()
	digest := sha256.Sum256(payload)
	statePath := svc.stateStorePath
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := os.Remove(statePath); err != nil && !os.IsNotExist(err) {
			t.Errorf("remove state store: %v", err)
		}
		if err := os.Mkdir(statePath, 0o700); err != nil && !os.IsExist(err) {
			t.Errorf("replace state store with directory: %v", err)
		}
		serveModelWithRange(w, r, payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL
	svc.modelDownloadMaxAttempts = 1

	asset, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
		modelID:        "local.test.terminal-persist-failure",
		displayName:    "Terminal persistence failure",
		capabilities:   []string{"text.generate"},
		entry:          "model.gguf",
		files:          []string{"model.gguf"},
		repo:           "test/terminal-persist-failure",
		revision:       "main",
		totalSizeBytes: int64(len(payload)),
		hashes:         map[string]string{"model.gguf": "sha256:" + hex.EncodeToString(digest[:])},
	})
	if status.Code(err) != codes.Unavailable || asset != nil {
		t.Fatalf("completion persistence failure asset=%+v err=%v", asset, err)
	}
	svc.mu.RLock()
	assetCount := len(svc.modelAssets)
	svc.mu.RUnlock()
	if assetCount != 0 {
		t.Fatalf("completion persistence failure published %d ModelAssets", assetCount)
	}
	entries, readErr := os.ReadDir(filepath.Join(svc.resolvedLocalModelsPath(), "resolved"))
	if readErr != nil {
		t.Fatalf("read resolved root: %v", readErr)
	}
	if len(entries) != 0 {
		t.Fatalf("completion persistence failure retained resolved payload: %v", entries)
	}
}

func TestResumeRestoredManagedModelDownloadRebuildsExecutorAndRangePrefix(t *testing.T) {
	svc := newTestService(t)
	descriptor := svc.verifiedAssetDescriptorForAssetID("test.chat.qwen2")
	if descriptor == nil {
		t.Fatal("test verified descriptor not found")
	}
	payload := validTestGGUF()
	descriptor.TotalSizeBytes = int64(len(payload))
	prefixLen := len(payload) / 3
	modelID := descriptor.GetAssetId()
	spec := managedDownloadedModelSpec{
		modelID:           modelID,
		displayName:       descriptor.GetTitle(),
		catalogAssetID:    descriptor.GetAssetId(),
		catalogTemplateID: descriptor.GetTemplateId(),
		kind:              descriptor.GetKind(),
		capabilities:      append([]string(nil), descriptor.GetCapabilities()...),
		engine:            descriptor.GetEngine(),
		entry:             descriptor.GetEntry(),
		files:             append([]string(nil), descriptor.GetFiles()...),
		license:           descriptor.GetLicense(),
		sourceProvenance:  "test catalog conversion provenance",
		repo:              descriptor.GetRepo(),
		revision:          descriptor.GetRevision(),
		hashes:            cloneStringMap(descriptor.GetHashes()),
		engineConfig:      cloneStruct(descriptor.GetEngineConfig()),
	}
	transfer, err := svc.newManagedModelDownloadTransfer(localTransferMutation{
		ModelID:       modelID,
		Phase:         "download",
		State:         localTransferStateRunning,
		BytesReceived: 0,
		BytesTotal:    int64(len(payload)),
		Message:       "downloading model.gguf",
	}, spec)
	if err != nil {
		t.Fatalf("capture managed download transfer: %v", err)
	}
	stageDir := managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), transfer.GetInstallSessionId())
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatalf("create restored staging: %v", err)
	}
	partialPath := filepath.Join(stageDir, descriptor.GetEntry()+".download")
	if err := os.WriteFile(partialPath, payload[:prefixLen], 0o644); err != nil {
		t.Fatalf("write restored prefix: %v", err)
	}

	statePath := svc.stateStorePath
	modelsRoot := svc.resolvedLocalModelsPath()
	runtimeRoot := svc.runtimeDataRoot
	logger := svc.logger
	svc.Close()

	restored, err := NewWithProductControlDataRoot(logger, nil, statePath, 0, modelsRoot, runtimeRoot)
	if err != nil {
		t.Fatalf("restore local service: %v", err)
	}
	defer restored.Close()
	restoredTransfer := restored.localTransferSummary(transfer.GetInstallSessionId())
	if restoredTransfer.GetState() != localTransferStatePaused {
		t.Fatalf("restored transfer state = %q, want paused", restoredTransfer.GetState())
	}
	if restoredTransfer.GetBytesReceived() != int64(prefixLen) {
		t.Fatalf("restored bytesReceived = %d, want on-disk prefix %d", restoredTransfer.GetBytesReceived(), prefixLen)
	}

	var rangeStart int64 = -1
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wantPath := "/" + descriptor.GetRepo() + "/resolve/" + descriptor.GetRevision() + "/" + descriptor.GetEntry()
		if r.URL.Path != wantPath {
			http.NotFound(w, r)
			return
		}
		rangeHeader := strings.TrimSpace(r.Header.Get("Range"))
		if rangeHeader != "" {
			startToken := strings.TrimSuffix(strings.TrimPrefix(rangeHeader, "bytes="), "-")
			start, parseErr := strconv.ParseInt(startToken, 10, 64)
			if parseErr == nil {
				atomic.StoreInt64(&rangeStart, start)
			}
		}
		serveModelWithRange(w, r, payload)
	}))
	defer server.Close()
	restored.hfDownloadBaseURL = server.URL

	restored.mu.Lock()
	subscriberID, updates := restored.addTransferSubscriberLocked()
	restored.mu.Unlock()
	defer restored.removeTransferSubscriber(subscriberID)

	response, err := restored.ResumeLocalTransfer(context.Background(), &runtimev1.ResumeLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	})
	if err != nil {
		t.Fatalf("ResumeLocalTransfer: %v", err)
	}
	if got := response.GetTransfer().GetBytesReceived(); got != int64(prefixLen) {
		t.Fatalf("resume response bytesReceived = %d, want prefix %d", got, prefixLen)
	}
	select {
	case event := <-updates:
		if event.GetBytesReceived() < int64(prefixLen) {
			t.Fatalf("first resumed event bytesReceived = %d, want >= %d", event.GetBytesReceived(), prefixLen)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("resume published no progress event")
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if summary := restored.localTransferSummary(transfer.GetInstallSessionId()); summary.GetState() == localTransferStateCompleted {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	completed := restored.localTransferSummary(transfer.GetInstallSessionId())
	if completed.GetState() != localTransferStateCompleted {
		t.Fatalf("resumed transfer did not complete: %+v", completed)
	}
	if got := atomic.LoadInt64(&rangeStart); got != int64(prefixLen) {
		t.Fatalf("Range start = %d, want %d", got, prefixLen)
	}
	restored.mu.RLock()
	record := cloneModelAsset(restored.modelAssets[completed.GetAssetId()])
	restored.mu.RUnlock()
	if record == nil {
		t.Fatal("resumed transfer did not commit the installed ModelAsset record")
	}
	if got := record.GetProvenance().GetFields()["source_provenance"].GetStringValue(); got != "test catalog conversion provenance" {
		t.Fatalf("resumed ModelAsset source provenance = %q", got)
	}
	if len(restored.modelAssets) != 1 {
		t.Fatalf("resumed ModelAsset inventory count = %d, want 1", len(restored.modelAssets))
	}
	if completed.GetAssetId() == "" || completed.GetAssetId() != record.GetModelAssetId() || !strings.HasPrefix(completed.GetAssetId(), "model_") {
		t.Fatalf("resumed transfer committed non-ModelAsset identity: transfer=%q record=%q", completed.GetAssetId(), record.GetModelAssetId())
	}
	committedDir := restored.modelAssetDirectories[record.GetModelAssetId()]
	committed, err := os.ReadFile(filepath.Join(committedDir, descriptor.GetEntry()))
	if err != nil {
		t.Fatalf("read committed entry: %v", err)
	}
	if !bytes.Equal(committed, payload) {
		t.Fatalf("committed entry bytes = %d, want %d", len(committed), len(payload))
	}
	wantHash := descriptor.GetHashes()[descriptor.GetEntry()]
	gotHash := ""
	for _, file := range record.GetFiles() {
		if file.GetRelativePath() == descriptor.GetEntry() {
			gotHash = file.GetSha256()
			break
		}
	}
	if gotHash != strings.TrimPrefix(wantHash, "sha256:") {
		t.Fatalf("committed sha256 = %q, want %q", gotHash, wantHash)
	}
	if _, err := os.Stat(stageDir); !os.IsNotExist(err) {
		t.Fatalf("completed staging still exists: %s err=%v", stageDir, err)
	}
}

func TestActiveManagedModelDownloadWithoutDurableSpecIsIsolated(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.resume-catalog-missing"
	svc.newLocalTransfer(localTransferKindDownload, localTransferMutation{
		ModelID: modelID,
		Phase:   "download",
		State:   localTransferStateRunning,
	})
	statePath := svc.stateStorePath
	svc.Close()

	snapshot, diagnostics, rewriteRequired, err := loadLocalStateSnapshotIsolated(statePath)
	if err != nil {
		t.Fatalf("load isolated local state: %v", err)
	}
	if len(snapshot.Transfers) != 0 {
		t.Fatalf("active transfer without spec remained available: %+v", snapshot.Transfers)
	}
	if len(diagnostics) != 1 || !rewriteRequired {
		t.Fatalf("missing-spec diagnostics=%d rewrite=%t, want 1/true", len(diagnostics), rewriteRequired)
	}
	if _, statErr := os.Stat(diagnostics[0].QuarantinePath); statErr != nil {
		t.Fatalf("missing-spec quarantine was not retained: %v", statErr)
	}
}

func TestManagedModelDownloadNetworkFailurePreservesRetryableStaging(t *testing.T) {
	svc := newTestService(t)
	svc.modelDownloadMaxAttempts = 1
	modelID := "local.test.network-resume"
	payload := []byte(strings.Repeat("network-resume-payload", 4096))
	sum := sha256.Sum256(payload)
	var requests int32
	var rangeStart int64 = -1
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&requests, 1) > 1 {
			if rangeHeader := strings.TrimSpace(r.Header.Get("Range")); rangeHeader != "" {
				startToken := strings.TrimSuffix(strings.TrimPrefix(rangeHeader, "bytes="), "-")
				if start, parseErr := strconv.ParseInt(startToken, 10, 64); parseErr == nil {
					atomic.StoreInt64(&rangeStart, start)
				}
			}
			serveModelWithRange(w, r, payload)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload[:4096])
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			t.Error("httptest response does not support hijacking")
			return
		}
		conn, _, err := hijacker.Hijack()
		if err != nil {
			t.Errorf("hijack response: %v", err)
			return
		}
		_ = conn.Close()
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL

	if _, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadFailureSpec(modelID, hex.EncodeToString(sum[:]))); err == nil {
		t.Fatal("expected interrupted network download to fail")
	}
	transfer := transferForAssetForTest(t, svc, modelID)
	if transfer.GetState() != localTransferStateFailed || !transfer.GetRetryable() {
		t.Fatalf("network failure transfer = %+v, want failed/retryable", transfer)
	}
	partialPath := filepath.Join(managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), transfer.GetInstallSessionId()), "model.bin.download")
	if info, err := os.Stat(partialPath); err != nil || info.Size() == 0 {
		t.Fatalf("network failure partial = %+v, err=%v", info, err)
	}
	prefixInfo, err := os.Stat(partialPath)
	if err != nil {
		t.Fatalf("stat retryable prefix: %v", err)
	}
	statePath := svc.stateStorePath
	modelsRoot := svc.resolvedLocalModelsPath()
	runtimeRoot := svc.runtimeDataRoot
	logger := svc.logger
	svc.Close()

	restored, err := NewWithProductControlDataRoot(logger, nil, statePath, 0, modelsRoot, runtimeRoot)
	if err != nil {
		t.Fatalf("restore retryable transfer: %v", err)
	}
	defer restored.Close()
	restored.hfDownloadBaseURL = server.URL
	restored.modelDownloadMaxAttempts = 1
	response, err := restored.ResumeLocalTransfer(context.Background(), &runtimev1.ResumeLocalTransferRequest{
		InstallSessionId: transfer.GetInstallSessionId(),
	})
	if err != nil {
		t.Fatalf("resume retryable failed transfer: %v", err)
	}
	if response.GetTransfer().GetState() != localTransferStateRunning {
		t.Fatalf("retryable resume state = %q, want running", response.GetTransfer().GetState())
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if summary := restored.localTransferSummary(transfer.GetInstallSessionId()); summary.GetState() == localTransferStateCompleted {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	completed := restored.localTransferSummary(transfer.GetInstallSessionId())
	if completed.GetState() != localTransferStateCompleted {
		t.Fatalf("retryable resumed transfer did not complete: %+v", completed)
	}
	if got := atomic.LoadInt64(&rangeStart); got != prefixInfo.Size() {
		t.Fatalf("retryable resume Range start = %d, want %d", got, prefixInfo.Size())
	}
	if _, err := os.Stat(filepath.Dir(partialPath)); !os.IsNotExist(err) {
		t.Fatalf("completed retryable staging still exists: %s err=%v", filepath.Dir(partialPath), err)
	}
}

func TestManagedModelDownloadExplicitCancelClearsStaging(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.explicit-cancel"
	payload := []byte(strings.Repeat("cancel-payload", 1<<18))
	sum := sha256.Sum256(payload)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		for offset := 0; offset < len(payload); offset += 1024 {
			end := offset + 1024
			if end > len(payload) {
				end = len(payload)
			}
			if _, err := w.Write(payload[offset:end]); err != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
			time.Sleep(time.Millisecond)
		}
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL

	result := make(chan error, 1)
	go func() {
		_, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadFailureSpec(modelID, hex.EncodeToString(sum[:])))
		result <- err
	}()
	transfer := awaitTransferBytesForTest(t, svc, modelID)
	if _, err := svc.CancelLocalTransfer(context.Background(), &runtimev1.CancelLocalTransferRequest{InstallSessionId: transfer.GetInstallSessionId()}); err != nil {
		t.Fatalf("CancelLocalTransfer: %v", err)
	}
	select {
	case err := <-result:
		if !errors.Is(err, errLocalTransferCancelled) {
			t.Fatalf("cancelled download error = %v, want errLocalTransferCancelled", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancelled download did not stop within the bounded test window")
	}
	cancelled := svc.localTransferSummary(transfer.GetInstallSessionId())
	if cancelled.GetState() != localTransferStateCancelled || cancelled.GetRetryable() {
		t.Fatalf("cancelled transfer = %+v", cancelled)
	}
	stageDir := managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), transfer.GetInstallSessionId())
	if _, err := os.Stat(stageDir); !os.IsNotExist(err) {
		t.Fatalf("cancelled staging still exists: %s err=%v", stageDir, err)
	}
}

func TestManagedModelDownloadHashMismatchClearsStagingAndIsNotRetryable(t *testing.T) {
	svc := newTestService(t)
	modelID := "local.test.hash-mismatch"
	payload := []byte("hash-mismatch-payload")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	svc.hfDownloadBaseURL = server.URL

	_, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadFailureSpec(modelID, strings.Repeat("0", 64)))
	if !errors.Is(err, errModelDownloadHashMismatch) {
		t.Fatalf("hash mismatch error = %v, want errModelDownloadHashMismatch", err)
	}
	transfer := transferForAssetForTest(t, svc, modelID)
	if transfer.GetState() != localTransferStateFailed || transfer.GetRetryable() {
		t.Fatalf("hash mismatch transfer = %+v, want failed/non-retryable", transfer)
	}
	stageDir := managedModelDownloadStageDir(svc.resolvedLocalModelsPath(), transfer.GetInstallSessionId())
	if _, err := os.Stat(stageDir); !os.IsNotExist(err) {
		t.Fatalf("hash-mismatch staging still exists: %s err=%v", stageDir, err)
	}
}

func managedDownloadFailureSpec(modelID string, expectedHash string) managedDownloadedModelSpec {
	return managedDownloadedModelSpec{
		modelID:  modelID,
		entry:    "model.bin",
		files:    []string{"model.bin"},
		repo:     "test/repo",
		revision: "main",
		hashes:   map[string]string{"model.bin": "sha256:" + expectedHash},
	}
}

func transferForAssetForTest(t *testing.T, svc *Service, modelID string) *runtimev1.LocalTransferSessionSummary {
	t.Helper()
	svc.mu.RLock()
	defer svc.mu.RUnlock()
	for id, summary := range svc.transfers {
		if summary != nil && transferMatchesSourceForTest(svc, id, summary, modelID) {
			return svc.projectedTransferSummaryLocked(summary)
		}
	}
	t.Fatalf("transfer for source %q not found", modelID)
	return nil
}

func transferMatchesSourceForTest(svc *Service, id string, summary *runtimev1.LocalTransferSessionSummary, modelID string) bool {
	if summary.GetSourceLabel() == modelID {
		return true
	}
	spec, exists := svc.managedModelDownloadSpecs[id]
	return exists && spec.modelID == modelID
}

func awaitTransferBytesForTest(t *testing.T, svc *Service, modelID string) *runtimev1.LocalTransferSessionSummary {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		svc.mu.RLock()
		for id, summary := range svc.transfers {
			if summary != nil && transferMatchesSourceForTest(svc, id, summary, modelID) && summary.GetBytesReceived() > 0 {
				cloned := svc.projectedTransferSummaryLocked(summary)
				svc.mu.RUnlock()
				return cloned
			}
		}
		svc.mu.RUnlock()
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("transfer for asset %q did not report bytes", modelID)
	return nil
}

func TestInstallManagedDownloadedModelRejectsInvalidGGUFBeforePublish(t *testing.T) {
	cases := []struct {
		name    string
		entry   string
		files   map[string][]byte
		badFile string
	}{
		{
			name:    "too small gguf",
			entry:   "model.gguf",
			files:   map[string][]byte{"model.gguf": append([]byte("GGUF"), bytes.Repeat([]byte{1}, 64)...)},
			badFile: "model.gguf",
		},
		{
			name:    "non-gguf magic",
			entry:   "model.gguf",
			files:   map[string][]byte{"model.gguf": append([]byte("MZ\x90\x00"), bytes.Repeat([]byte{1}, 4096)...)},
			badFile: "model.gguf",
		},
		{
			name:    "256-byte zero-after-magic placeholder",
			entry:   "model.gguf",
			files:   map[string][]byte{"model.gguf": append([]byte("GGUF"), bytes.Repeat([]byte{0}, 4096)...)},
			badFile: "model.gguf",
		},
		{
			name:    "disguised gguf_file",
			entry:   "Mainline_Support/model.gguf_file",
			files:   map[string][]byte{"Mainline_Support/model.gguf_file": append([]byte("PK\x03\x04"), bytes.Repeat([]byte{1}, 4096)...)},
			badFile: "Mainline_Support/model.gguf_file",
		},
		{
			name:  "disguised companion mmproj gguf",
			entry: "model.gguf",
			files: map[string][]byte{
				"model.gguf":  validTestGGUF(),
				"mmproj.gguf": append([]byte("NOTG"), bytes.Repeat([]byte{1}, 4096)...),
			},
			badFile: "mmproj.gguf",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := newTestService(t)
			hashes := make(map[string]string, len(tc.files))
			fileList := make([]string, 0, len(tc.files))
			for rel, body := range tc.files {
				sum := sha256.Sum256(body)
				hashes[rel] = "sha256:" + hex.EncodeToString(sum[:])
				fileList = append(fileList, rel)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				prefix := "/owner/repo/resolve/main/"
				if !strings.HasPrefix(r.URL.Path, prefix) {
					http.NotFound(w, r)
					return
				}
				rel := strings.TrimPrefix(r.URL.Path, prefix)
				body, ok := tc.files[rel]
				if !ok {
					http.NotFound(w, r)
					return
				}
				_, _ = w.Write(body)
			}))
			defer server.Close()
			svc.hfDownloadBaseURL = server.URL

			_, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
				modelID:      "local/bad-gguf",
				capabilities: []string{"text.generate"},
				engine:       "llama",
				entry:        tc.entry,
				files:        fileList,
				repo:         "owner/repo",
				revision:     "main",
				hashes:       hashes,
			})
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_LOCAL_MANIFEST_INVALID {
				t.Fatalf("err = %v (reason=%v ok=%v), want AI_LOCAL_MANIFEST_INVALID", err, reason, ok)
			}
			badSum := sha256.Sum256(tc.files[tc.badFile])
			badObjPath, pathErr := modelObjectPath(svc.resolvedLocalModelsPath(), hex.EncodeToString(badSum[:]))
			if pathErr != nil {
				t.Fatalf("modelObjectPath: %v", pathErr)
			}
			if _, statErr := os.Stat(badObjPath); !os.IsNotExist(statErr) {
				t.Fatalf("disguised GGUF published orphan object at %s (statErr=%v)", badObjPath, statErr)
			}
			if len(svc.modelAssets) != 0 {
				t.Fatalf("modelAssets count = %d, want 0", len(svc.modelAssets))
			}
		})
	}
}

func TestInstallManagedDownloadedModelRejectsDisguisedReusedGGUFObject(t *testing.T) {
	badBody := append([]byte("NOTG"), bytes.Repeat([]byte{2}, 4096)...)
	badSum := sha256.Sum256(badBody)
	badHex := hex.EncodeToString(badSum[:])
	goodBody := validTestGGUF()
	goodSum := sha256.Sum256(goodBody)
	goodHex := hex.EncodeToString(goodSum[:])

	for _, tc := range []struct {
		name   string
		entry  string
		files  []string
		hashes map[string]string
	}{
		{
			name:   "reused bad entry gguf",
			entry:  "model.gguf",
			files:  []string{"model.gguf"},
			hashes: map[string]string{"model.gguf": "sha256:" + badHex},
		},
		{
			name:   "reused bad companion mmproj gguf",
			entry:  "model.gguf",
			files:  []string{"model.gguf", "mmproj.gguf"},
			hashes: map[string]string{"model.gguf": "sha256:" + goodHex, "mmproj.gguf": "sha256:" + badHex},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := newTestService(t)
			modelsRoot := svc.resolvedLocalModelsPath()
			seedObject := func(hexDigest string, body []byte) {
				tmp := filepath.Join(t.TempDir(), hexDigest)
				if err := os.WriteFile(tmp, body, 0o644); err != nil {
					t.Fatalf("write seed object: %v", err)
				}
				if _, _, err := publishModelObjectIfAbsent(modelsRoot, hexDigest, tmp); err != nil {
					t.Fatalf("publish seed object: %v", err)
				}
			}
			seedObject(badHex, badBody)
			seedObject(goodHex, goodBody)

			svc.hfDownloadBaseURL = "http://127.0.0.1:1" // Must reuse seeded objects without HTTP.
			_, err := svc.installManagedDownloadedModel(context.Background(), managedDownloadedModelSpec{
				modelID:      "local/reused-bad-gguf",
				capabilities: []string{"text.generate"},
				engine:       "llama",
				entry:        tc.entry,
				files:        tc.files,
				repo:         "owner/repo",
				revision:     "main",
				hashes:       tc.hashes,
			})
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_LOCAL_MANIFEST_INVALID {
				t.Fatalf("reused disguised GGUF err = %v (reason=%v ok=%v), want AI_LOCAL_MANIFEST_INVALID", err, reason, ok)
			}
			if len(svc.modelAssets) != 0 {
				t.Fatalf("modelAssets count = %d, want 0", len(svc.modelAssets))
			}
		})
	}
}

func TestInstallManagedDownloadedModelValidatesWholeDistributionReuse(t *testing.T) {
	invalidCases := []struct {
		name     string
		fileName string
		body     []byte
	}{
		{name: "too small gguf", fileName: "model.gguf", body: append([]byte("GGUF"), bytes.Repeat([]byte{1}, 64)...)},
		{name: "non-gguf magic", fileName: "model.gguf", body: append([]byte("MZ\x90\x00"), bytes.Repeat([]byte{1}, 4096)...)},
		{name: "256-byte zero-after-magic placeholder", fileName: "model.gguf", body: append([]byte("GGUF"), bytes.Repeat([]byte{0}, 4096)...)},
	}

	for _, tc := range invalidCases {
		t.Run("rejects imported "+tc.name, func(t *testing.T) {
			svc := newTestService(t)
			srcPath := filepath.Join(t.TempDir(), tc.fileName)
			if err := os.WriteFile(srcPath, tc.body, 0o600); err != nil {
				t.Fatalf("write source file: %v", err)
			}
			source, err := inspectModelAssetSource(srcPath, tc.fileName)
			if err != nil {
				t.Fatalf("inspectModelAssetSource: %v", err)
			}
			imported, err := svc.importModelAssetSync(context.Background(), "", source)
			if err != nil {
				t.Fatalf("importModelAssetSync: %v", err)
			}

			sum := sha256.Sum256(tc.body)
			sumHex := hex.EncodeToString(sum[:])
			svc.hfDownloadBaseURL = "http://127.0.0.1:1" // Must hit whole-distribution reuse without HTTP.
			_, transferID, err := svc.installManagedDownloadedModelWithTransfer(context.Background(), managedDownloadedModelSpec{
				modelID:        "local/whole-reuse-bad",
				capabilities:   []string{"text.generate"},
				engine:         "llama",
				entry:          tc.fileName,
				files:          []string{tc.fileName},
				repo:           "owner/repo",
				revision:       "main",
				hashes:         map[string]string{tc.fileName: "sha256:" + sumHex},
				totalSizeBytes: int64(len(tc.body)),
			}, "")
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_LOCAL_MANIFEST_INVALID {
				t.Fatalf("whole-distribution reuse err = %v (reason=%v ok=%v), want AI_LOCAL_MANIFEST_INVALID", err, reason, ok)
			}
			summary := svc.localTransferSummary(transferID)
			if got := summary.GetReasonCode(); got != runtimev1.ReasonCode_AI_LOCAL_MANIFEST_INVALID.String() {
				t.Fatalf("reuse transfer failure reason = %q", got)
			}
			if summary.GetState() != localTransferStateFailed || summary.GetRetryable() || summary.GetDisposition() == runtimev1.LocalTransferDisposition_LOCAL_TRANSFER_DISPOSITION_REUSED {
				t.Fatalf("transfer summary = %+v, want failed/non-retryable and not REUSED", summary)
			}
			if svc.modelAssets[imported.GetModelAssetId()] == nil {
				t.Fatalf("pre-existing locally imported ModelAsset %s was unexpectedly removed", imported.GetModelAssetId())
			}
		})
	}

	t.Run("admits imported valid gguf with REUSED disposition", func(t *testing.T) {
		svc := newTestService(t)
		body := validTestGGUF()
		srcPath := filepath.Join(t.TempDir(), "model.gguf")
		if err := os.WriteFile(srcPath, body, 0o600); err != nil {
			t.Fatalf("write valid gguf: %v", err)
		}
		source, err := inspectModelAssetSource(srcPath, "model.gguf")
		if err != nil {
			t.Fatalf("inspectModelAssetSource: %v", err)
		}
		imported, err := svc.importModelAssetSync(context.Background(), "", source)
		if err != nil {
			t.Fatalf("importModelAssetSync: %v", err)
		}

		sum := sha256.Sum256(body)
		sumHex := hex.EncodeToString(sum[:])
		svc.hfDownloadBaseURL = "http://127.0.0.1:1" // Must reuse without HTTP.
		reused, transferID, err := svc.installManagedDownloadedModelWithTransfer(context.Background(), managedDownloadedModelSpec{
			modelID:        "local/whole-reuse-valid",
			capabilities:   []string{"text.generate"},
			engine:         "llama",
			entry:          "model.gguf",
			files:          []string{"model.gguf"},
			repo:           "owner/repo",
			revision:       "main",
			hashes:         map[string]string{"model.gguf": "sha256:" + sumHex},
			totalSizeBytes: int64(len(body)),
		}, "")
		if err != nil {
			t.Fatalf("whole-distribution reuse of valid GGUF failed: %v", err)
		}
		if reused.GetModelAssetId() != imported.GetModelAssetId() {
			t.Fatalf("reused ModelAssetId = %q, want %q", reused.GetModelAssetId(), imported.GetModelAssetId())
		}
		summary := svc.localTransferSummary(transferID)
		if summary.GetDisposition() != runtimev1.LocalTransferDisposition_LOCAL_TRANSFER_DISPOSITION_REUSED {
			t.Fatalf("transfer disposition = %v, want LOCAL_TRANSFER_DISPOSITION_REUSED", summary.GetDisposition())
		}
	})
}
