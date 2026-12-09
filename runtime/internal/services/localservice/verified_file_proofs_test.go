package localservice

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/modelassetintegrity"
)

func TestPersistedFileIdentityColdStartZeroHashTamperLegacyAndInvalidation(t *testing.T) {
	for _, tc := range []struct {
		name              string
		publishedManifest bool
	}{
		{name: "standard_store", publishedManifest: false},
		{name: "runtime_published_manifests", publishedManifest: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setLocalRuntimePlatformForTest(t, "darwin", "arm64")
			root := t.TempDir()
			modelsRoot := filepath.Join(root, "models")
			statePath := filepath.Join(root, "core", "local-state.json")

			openSvc := func() *Service {
				var svc *Service
				var err error
				if tc.publishedManifest {
					svc, err = NewRuntimeWithProductControlDataRoot(nil, nil, statePath, 0, modelsRoot, root)
					if err != nil {
						t.Fatalf("NewRuntimeWithProductControlDataRoot: %v", err)
					}
				} else {
					svc, err = NewWithProductControlDataRoot(nil, nil, statePath, 0, modelsRoot, root)
					if err != nil {
						t.Fatalf("NewWithProductControlDataRoot: %v", err)
					}
				}
				return svc
			}

			svc := openSvc()
			seedLlamaSelectedSourcesForLoadoutTest(t, svc, root, capabilitydriver.LlamaEmbedDriver{})
			source := filepath.Join(t.TempDir(), "cold-start-embed.gguf")
			if err := os.WriteFile(source, validEmbeddingTestGGUF(), 0o600); err != nil {
				t.Fatal(err)
			}
			asset := importModelAssetForTest(t, svc, source, "Cold-start embedding")
			prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Cold-start embedding loadout", asset)
			committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)

			svc.mu.RLock()
			entryPath := filepath.Join(svc.modelAssetDirectories[asset.GetModelAssetId()], filepath.FromSlash(asset.GetEntry()))
			svc.mu.RUnlock()
			info, err := os.Lstat(entryPath)
			if err != nil {
				t.Fatal(err)
			}
			coldHashes := 0
			if modelassetintegrity.FileStamp(entryPath, info) == "" {
				coldHashes = len(asset.GetFiles())
			}
			wantRestored := len(asset.GetFiles()) - coldHashes
			sidecarPath := svc.verifiedFileProofStorePath()
			if _, err := os.Stat(sidecarPath); err != nil {
				t.Fatalf("expected persisted verified file proof sidecar at %s: %v", sidecarPath, err)
			}
			svc.Close()

			// Only filesystem-proven generations can restore a cold admission proof.
			restarted := openSvc()
			restarted.OpenModelAssetReclamation()
			hashCalls := 0
			restarted.mu.Lock()
			restarted.entryFileSHA256 = func(path string) (string, error) {
				hashCalls++
				return computeFileSHA256(path)
			}
			restarted.mu.Unlock()

			mgr, err := engine.NewManager(nil, engine.ManagedRoots{
				Environments: filepath.Join(t.TempDir(), "environments"),
				Dependencies: filepath.Join(t.TempDir(), "dependencies"),
			}, nil)
			if err != nil {
				t.Fatalf("engine.NewManager: %v", err)
			}
			restarted.SetEngineManager(engine.NewServiceAdapter(mgr))

			// Verify SetEngineManager seeded the restored proofs directly into the engine store
			// and lockModelAssetMutation invalidates them.
			spy := &spyEngineProofManager{EngineManager: engine.NewServiceAdapter(mgr)}
			restarted.SetEngineManager(spy)
			if len(spy.seeded) != wantRestored {
				t.Fatalf("SetEngineManager seeded %d proofs into engine store, want %d", len(spy.seeded), wantRestored)
			}

			captured, err := restarted.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
			if err != nil || captured == nil {
				t.Fatalf("cold-start CaptureLocalExecution: captured=%+v err=%v", captured, err)
			}
			captured.ModelAssetUse.Release()
			if hashCalls != coldHashes {
				t.Fatalf("cold-start CaptureLocalExecution hashed %d times, want %d", hashCalls, coldHashes)
			}

			// Managed mutation invalidates BOTH localservice AND the wired engine.Manager cache.
			restarted.lockModelAssetMutation()
			restarted.modelAssetMutationMu.Unlock()
			if retainedProofsForTest(restarted) != 0 {
				t.Fatal("lockModelAssetMutation did not clear localservice admission proofs")
			}
			if spy.invalidations == 0 {
				t.Fatal("lockModelAssetMutation did not invalidate wired engine proof store")
			}
			restarted.Close()

			// (b) Legacy record without persisted file identity yet: delete sidecar, restart ->
			// startup hydrates 0 proofs, first use runs ONE strong SHA-256 pass to backfill
			// and persist the sidecar for filesystems with durable generation evidence.
			if err := os.Remove(sidecarPath); err != nil {
				t.Fatalf("remove sidecar for legacy test: %v", err)
			}
			// Browsing a model published before this environment had a digest
			// can reuse the digest across restarts when filesystem identity supports it.
			viewer := openSvc()
			viewHashes := 0
			viewer.entryFileSHA256 = func(path string) (string, error) {
				viewHashes++
				return computeFileSHA256(path)
			}
			if _, err := viewer.GetMachineLoadouts(t.Context(), &runtimev1.GetMachineLoadoutsRequest{}); err != nil {
				t.Fatal(err)
			}
			if viewHashes != len(asset.GetFiles()) {
				t.Fatalf("first overview hashed %d files, want %d", viewHashes, len(asset.GetFiles()))
			}
			viewer.Close()
			legacyRestarted := openSvc()
			if retainedProofsForTest(legacyRestarted) != 0 {
				t.Fatal("overview digests granted execution verification on restart")
			}
			legacyHashes := 0
			legacyRestarted.mu.Lock()
			legacyRestarted.entryFileSHA256 = func(path string) (string, error) {
				legacyHashes++
				return computeFileSHA256(path)
			}
			legacyRestarted.mu.Unlock()
			if _, err := legacyRestarted.GetMachineLoadouts(t.Context(), &runtimev1.GetMachineLoadoutsRequest{}); err != nil {
				t.Fatal(err)
			}
			if legacyHashes != coldHashes {
				t.Fatalf("second overview hashed %d unchanged files, want %d", legacyHashes, coldHashes)
			}
			captured, err = legacyRestarted.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
			if err != nil || captured == nil {
				t.Fatalf("legacy first CaptureLocalExecution: err=%v", err)
			}
			captured.ModelAssetUse.Release()
			if legacyHashes != coldHashes+len(asset.GetFiles()) {
				t.Fatalf("legacy first CaptureLocalExecution hashed %d times, want %d", legacyHashes, coldHashes+len(asset.GetFiles()))
			}
			if _, err := os.Stat(sidecarPath); err != nil {
				t.Fatalf("legacy first strong verification did not backfill sidecar %s: %v", sidecarPath, err)
			}
			legacyRestarted.Close()

			backfilledRestart := openSvc()
			backfilledHashes := 0
			backfilledRestart.mu.Lock()
			backfilledRestart.entryFileSHA256 = func(path string) (string, error) {
				backfilledHashes++
				return computeFileSHA256(path)
			}
			backfilledRestart.mu.Unlock()
			captured, err = backfilledRestart.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
			if err != nil || captured == nil {
				t.Fatalf("post-backfill restart CaptureLocalExecution: err=%v", err)
			}
			captured.ModelAssetUse.Release()
			if backfilledHashes != coldHashes {
				t.Fatalf("post-backfill restart hashed %d times, want %d", backfilledHashes, coldHashes)
			}
			backfilledRestart.Close()

			// (c) Same-size file replacement with old mtime <= LatestIntegrityCheckedAt
			// (different inode, even if still linked to a replaced object file!) MUST NOT
			// be hydrated on startup restore and MUST be rejected on admission!
			origBytes, err := os.ReadFile(entryPath)
			if err != nil {
				t.Fatal(err)
			}
			origInfo, err := os.Stat(entryPath)
			if err != nil {
				t.Fatal(err)
			}
			tampered := append([]byte(nil), origBytes...)
			tampered[len(tampered)-1] ^= 0x01
			objectPath, err := modelObjectPath(modelsRoot, asset.GetFiles()[0].GetSha256())
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(entryPath); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(objectPath); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(objectPath, tampered, origInfo.Mode().Perm()); err != nil {
				t.Fatal(err)
			}
			if err := os.Link(objectPath, entryPath); err != nil {
				t.Fatal(err)
			}
			if err := os.Chtimes(entryPath, origInfo.ModTime(), origInfo.ModTime()); err != nil {
				t.Fatal(err)
			}

			tamperedRestart := openSvc()
			defer tamperedRestart.Close()
			if retainedProofsForTest(tamperedRestart) != 0 {
				t.Fatalf("startup restore hydrated %d proofs for replaced inode with old mtime, want 0", retainedProofsForTest(tamperedRestart))
			}
			tamperedHashes := 0
			tamperedRestart.mu.Lock()
			tamperedRestart.entryFileSHA256 = func(path string) (string, error) {
				tamperedHashes++
				return computeFileSHA256(path)
			}
			tamperedRestart.mu.Unlock()
			_, err = tamperedRestart.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
			if grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH {
				t.Fatalf("replaced-inode admission err = reason:%s (%v), want AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH", grpcReasonForTest(err), err)
			}
			if tamperedHashes != len(asset.GetFiles()) {
				t.Fatalf("replaced-inode admission hashed %d times, want %d", tamperedHashes, len(asset.GetFiles()))
			}
		})
	}
}

func TestRemoveModelAssetEvictsPersistedFileProofs(t *testing.T) {
	svc := newTestService(t)
	source := filepath.Join(t.TempDir(), "remove-proof-embed.gguf")
	if err := os.WriteFile(source, validEmbeddingTestGGUF(), 0o600); err != nil {
		t.Fatal(err)
	}
	asset := importModelAssetForTest(t, svc, source, "Remove proof embedding")
	sidecarPath := svc.verifiedFileProofStorePath()
	if proofs := loadVerifiedFileProofStore(sidecarPath); len(proofs) != len(asset.GetFiles()) {
		t.Fatalf("sidecar proofs before removal = %d, want %d", len(proofs), len(asset.GetFiles()))
	}
	svc.OpenModelAssetReclamation()
	if _, err := svc.RemoveModelAsset(context.Background(), &runtimev1.RemoveModelAssetRequest{
		ModelAssetId: asset.GetModelAssetId(),
		Force:        true,
	}); err != nil {
		t.Fatalf("RemoveModelAsset: %v", err)
	}
	if proofs := loadVerifiedFileProofStore(sidecarPath); len(proofs) != 0 {
		t.Fatalf("sidecar proofs after RemoveModelAsset = %d, want 0", len(proofs))
	}
}

func TestRemoveModelAssetPreviewPreservesVerifiedFileProofs(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	root := t.TempDir()
	modelsRoot := filepath.Join(root, "models")
	statePath := filepath.Join(root, "core", "local-state.json")

	svc, err := NewWithProductControlDataRoot(nil, nil, statePath, 0, modelsRoot, root)
	if err != nil {
		t.Fatalf("NewWithProductControlDataRoot: %v", err)
	}
	defer svc.Close()
	svc.OpenModelAssetReclamation()
	seedLlamaSelectedSourcesForLoadoutTest(t, svc, root, capabilitydriver.LlamaEmbedDriver{})

	source := filepath.Join(t.TempDir(), "preview-proof-embed.gguf")
	if err := os.WriteFile(source, validEmbeddingTestGGUF(), 0o600); err != nil {
		t.Fatal(err)
	}
	asset := importModelAssetForTest(t, svc, source, "Preview proof embedding")
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Preview proof loadout", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)

	mgr, err := engine.NewManager(nil, engine.ManagedRoots{
		Environments: filepath.Join(t.TempDir(), "environments"),
		Dependencies: filepath.Join(t.TempDir(), "dependencies"),
	}, nil)
	if err != nil {
		t.Fatalf("engine.NewManager: %v", err)
	}
	spy := &spyEngineProofManager{EngineManager: engine.NewServiceAdapter(mgr)}
	svc.SetEngineManager(spy)

	hashCalls := 0
	svc.mu.Lock()
	svc.entryFileSHA256 = func(path string) (string, error) {
		hashCalls++
		return computeFileSHA256(path)
	}
	svc.mu.Unlock()

	// Warm admission before deletion preview -> 0 hashes.
	captured, err := svc.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	if err != nil || captured == nil {
		t.Fatalf("pre-preview CaptureLocalExecution: err=%v", err)
	}
	captured.ModelAssetUse.Release()
	if hashCalls != 0 {
		t.Fatalf("pre-preview CaptureLocalExecution hashed %d times, want 0", hashCalls)
	}

	// Non-force RemoveModelAsset preview must NOT invalidate cached proofs.
	preview, err := svc.RemoveModelAsset(context.Background(), &runtimev1.RemoveModelAssetRequest{
		ModelAssetId: asset.GetModelAssetId(),
		Force:        false,
	})
	if err != nil {
		t.Fatalf("RemoveModelAsset preview: %v", err)
	}
	if !preview.GetConfirmationRequired() {
		t.Fatal("expected ConfirmationRequired=true for non-force preview")
	}
	if len(preview.GetReferencingLoadoutIds()) != 1 || preview.GetReferencingLoadoutIds()[0] != committed.GetLoadoutId() {
		t.Fatalf("preview referencing loadouts = %v, want [%s]", preview.GetReferencingLoadoutIds(), committed.GetLoadoutId())
	}
	if spy.invalidations != 0 {
		t.Fatalf("non-force preview invalidated engine proof cache %d times, want 0", spy.invalidations)
	}
	if retainedProofsForTest(svc) == 0 {
		t.Fatal("non-force preview cleared localservice admission proofs")
	}

	// Subsequent admission after preview must STILL hash 0 times!
	captured, err = svc.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	if err != nil || captured == nil {
		t.Fatalf("post-preview CaptureLocalExecution: err=%v", err)
	}
	captured.ModelAssetUse.Release()
	if hashCalls != 0 {
		t.Fatalf("post-preview CaptureLocalExecution hashed %d times, want 0", hashCalls)
	}

	// Forced removal MUST invalidate cached proofs and evict persisted sidecar.
	if _, err := svc.RemoveModelAsset(context.Background(), &runtimev1.RemoveModelAssetRequest{
		ModelAssetId: asset.GetModelAssetId(),
		Force:        true,
	}); err != nil {
		t.Fatalf("RemoveModelAsset force: %v", err)
	}
	if spy.invalidations == 0 {
		t.Fatal("forced RemoveModelAsset did not invalidate engine proof cache")
	}
	if proofs := loadVerifiedFileProofStore(svc.verifiedFileProofStorePath()); len(proofs) != 0 {
		t.Fatalf("sidecar proofs after forced RemoveModelAsset = %d, want 0", len(proofs))
	}
}

type spyEngineProofManager struct {
	EngineManager
	seeded        []engine.VerifiedFileProof
	invalidations int
}

func (s *spyEngineProofManager) SeedVerifiedFileProofs(proofs ...engine.VerifiedFileProof) {
	s.seeded = append(s.seeded, proofs...)
	if inner, ok := s.EngineManager.(verifiedFileProofEngineStore); ok {
		inner.SeedVerifiedFileProofs(proofs...)
	}
}

func (s *spyEngineProofManager) InvalidateVerifiedFileProofs(modelAssetID string) {
	s.invalidations++
	if inner, ok := s.EngineManager.(verifiedFileProofEngineStore); ok {
		inner.InvalidateVerifiedFileProofs(modelAssetID)
	}
}
