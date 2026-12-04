package localservice

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func sha256HexForTest(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func newAdmissionHoldTestService(t *testing.T) *Service {
	t.Helper()
	svc := &Service{
		entryHashCache:         make(map[string]entryHashCacheState),
		admissionPayloadProofs: make(map[string]admissionPayloadProof),
	}
	t.Cleanup(svc.releaseAdmissionHolds)
	return svc
}

// admitForTest runs one admission's locked verification of a payload.
func admitForTest(t *testing.T, svc *Service, path string) string {
	t.Helper()
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := svc.admitPayloadLocked(context.Background(), admissionPass{}, path, info, "generation")
	if err != nil {
		t.Fatal(err)
	}
	return sum
}

func retainedProofsForTest(svc *Service) int {
	svc.mu.RLock()
	defer svc.mu.RUnlock()
	return len(svc.admissionPayloadProofs)
}

func TestAdmissionPayloadReusesIdentityBoundProofAndRehashesOnChangeOrInvalidation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "payload.bin")
	first := bytes.Repeat([]byte("A"), 4096)
	second := bytes.Repeat([]byte("B"), len(first)+64)
	third := bytes.Repeat([]byte("C"), len(second))
	if err := os.WriteFile(path, first, 0o600); err != nil {
		t.Fatal(err)
	}
	svc := newAdmissionHoldTestService(t)
	hashed := 0
	svc.mu.Lock()
	svc.entryFileSHA256 = func(p string) (string, error) {
		hashed++
		return computeFileSHA256(p)
	}
	svc.mu.Unlock()

	// Cold admission hashes once and caches the proof bound to (path, identity, size, mtime, generation).
	if got := admitForTest(t, svc, path); got != sha256HexForTest(first) {
		t.Fatalf("first admission digest = %s", got)
	}
	if hashed != 1 || retainedProofsForTest(svc) != 1 {
		t.Fatalf("after cold admission hashed=%d proofs=%d, want 1, 1", hashed, retainedProofsForTest(svc))
	}

	// Repeated hot-path admissions reuse the proof with zero SHA-256 reads on all platforms.
	for range 3 {
		if got := admitForTest(t, svc, path); got != sha256HexForTest(first) {
			t.Fatalf("warm admission digest = %s", got)
		}
	}
	if hashed != 1 {
		t.Fatalf("warm admissions hashed %d times, want 1", hashed)
	}

	// Size/mtime change invalidates reuse and rehashes cleanly.
	if err := os.WriteFile(path, second, 0o600); err != nil {
		t.Fatal(err)
	}
	if got, want := admitForTest(t, svc, path), sha256HexForTest(second); got != want {
		t.Fatalf("admission after size/mtime change = %s, want %s", got, want)
	}
	if hashed != 2 {
		t.Fatalf("after size/mtime change hashed=%d, want 2", hashed)
	}

	// Inode replacement with identical size and restored mtime still triggers rehash.
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, third, info.Mode().Perm()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if got, want := admitForTest(t, svc, path), sha256HexForTest(third); got != want {
		t.Fatalf("admission after inode replacement = %s, want %s", got, want)
	}
	if hashed != 3 {
		t.Fatalf("after inode replacement hashed=%d, want 3", hashed)
	}

	// Managed ModelAsset mutation invalidates every cached proof even if file metadata is unchanged.
	svc.lockModelAssetMutation()
	svc.modelAssetMutationMu.Unlock()
	if retainedProofsForTest(svc) != 0 {
		t.Fatal("a ModelAsset mutation kept cached admission proofs")
	}
	if got, want := admitForTest(t, svc, path), sha256HexForTest(third); got != want {
		t.Fatalf("admission after managed mutation invalidation = %s, want %s", got, want)
	}
	if hashed != 4 {
		t.Fatalf("after managed mutation invalidation hashed=%d, want 4", hashed)
	}
}

func TestAdmissionPayloadCachedPreLockProofInvalidatedByManagedMutationUnderLocks(t *testing.T) {
	first := bytes.Repeat([]byte("A"), 4096)
	second := bytes.Repeat([]byte("B"), len(first))
	for _, test := range []struct {
		name               string
		invalidate, reseed bool
		want               []byte
		wantHashes         int
	}{
		{name: "no invalidation reuses pre-lock proof", want: first, wantHashes: 0},
		{name: "managed mutation invalidates pre-lock proof", invalidate: true, want: second, wantHashes: 1},
		{name: "re-verified after invalidation reuses new proof", invalidate: true, reseed: true, want: second, wantHashes: 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "payload.bin")
			if err := os.WriteFile(path, first, 0o600); err != nil {
				t.Fatal(err)
			}
			svc := newAdmissionHoldTestService(t)
			ctx := context.Background()
			if admitForTest(t, svc, path) != sha256HexForTest(first) || retainedProofsForTest(svc) != 1 {
				t.Fatal("the first admission did not retain a proof")
			}
			info, err := os.Lstat(path)
			if err != nil {
				t.Fatal(err)
			}
			earlier, err := svc.verifyAdmissionPayload(ctx, path, info, "generation")
			if err != nil || !earlier.fromCache {
				t.Fatalf("pre-lock verification did not reuse cached proof: %+v err=%v", earlier, err)
			}
			pass := admissionPass{admissionPayloadKey(path): earlier}
			defer pass.close()
			if test.invalidate {
				svc.lockModelAssetMutation()
				svc.modelAssetMutationMu.Unlock()
				if err := os.WriteFile(path, second, 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
					t.Fatal(err)
				}
			}
			if test.reseed && admitForTest(t, svc, path) != sha256HexForTest(second) {
				t.Fatal("re-verifying admission hashed unexpected bytes")
			}
			hashed := 0
			svc.mu.Lock()
			svc.entryFileSHA256 = func(path string) (string, error) {
				hashed++
				return computeFileSHA256(path)
			}
			svc.mu.Unlock()
			info, err = os.Lstat(path)
			if err != nil {
				t.Fatal(err)
			}
			svc.modelAssetMutationMu.Lock()
			got, err := svc.admitPayloadLocked(ctx, pass, path, info, "generation")
			svc.modelAssetMutationMu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			if want := sha256HexForTest(test.want); got != want {
				t.Fatalf("locked capture digest = %s, want %s", got, want)
			}
			if hashed != test.wantHashes {
				t.Fatalf("locked capture hashed %d times, want %d", hashed, test.wantHashes)
			}
			if retainedProofsForTest(svc) != 1 {
				t.Fatalf("retained proofs = %d, want 1", retainedProofsForTest(svc))
			}
		})
	}
}

func TestCaptureRejectsDriftBehindPreLockProofInvalidatedBeforeLocks(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding prelock invalidation", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	svc.mu.RLock()
	entryPath := filepath.Join(svc.modelAssetDirectories[asset.GetModelAssetId()], filepath.FromSlash(asset.GetEntry()))
	svc.mu.RUnlock()
	ctx := context.Background()
	contract := capabilitydriver.TextEmbedCapabilityContract
	selected, err := svc.CaptureLocalExecution(ctx, contract, committed.GetLoadoutId())
	if err != nil {
		t.Fatal(err)
	}
	selected.ModelAssetUse.Release()

	pass, err := svc.preverifyLocalExecutionPayloads(ctx, contract, committed.GetLoadoutId())
	if err != nil {
		t.Fatal(err)
	}
	defer pass.close()
	if earlier := pass[admissionPayloadKey(entryPath)]; !earlier.fromCache {
		t.Fatalf("pre-lock verification did not reuse cached proof: %+v", earlier)
	}
	svc.lockModelAssetMutation()
	svc.modelAssetMutationMu.Unlock()
	info, err := os.Stat(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	drifted, err := os.ReadFile(entryPath)
	if err != nil {
		t.Fatal(err)
	}
	drifted[len(drifted)-1] ^= 0x01
	if err := os.WriteFile(entryPath, drifted, info.Mode().Perm()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(entryPath, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}

	svc.loadoutMutationMu.Lock()
	svc.modelAssetMutationMu.Lock()
	captured, err := svc.resolveLocalExecutionLocked(ctx, pass, contract, committed.GetLoadoutId())
	svc.modelAssetMutationMu.Unlock()
	svc.loadoutMutationMu.Unlock()
	if captured != nil || grpcReasonForTest(err) != runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH {
		t.Fatalf("capture after pre-lock invalidation = %+v reason:%s err:%v", captured, grpcReasonForTest(err), err)
	}
}

func TestCaptureLocalExecutionKeepsOnlyProofsOfCompletedCapture(t *testing.T) {
	svc, asset := loadoutEmbeddingFixture(t)
	prepared := prepareEmbeddingLoadoutForTest(t, svc, context.Background(), "", "Embedding proofs", asset)
	committed := commitLoadoutForTest(t, svc, context.Background(), prepared.GetPrepareId(), false)
	svc.releaseAdmissionHolds()

	// A capture that gives up waiting behind a ModelAsset change retains no proofs.
	svc.modelAssetMutationMu.Lock()
	deadline, stop := context.WithTimeout(context.Background(), 100*time.Millisecond)
	selected, err := svc.CaptureLocalExecution(deadline, capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	stop()
	svc.modelAssetMutationMu.Unlock()
	if selected != nil || status.Code(err) != codes.DeadlineExceeded {
		t.Fatalf("capture past its deadline = %+v err=%v", selected, err)
	}
	if retainedProofsForTest(svc) != 0 {
		t.Fatal("an abandoned capture retained admission proofs")
	}

	svc.OpenModelAssetReclamation()
	selected, err = svc.CaptureLocalExecution(context.Background(), capabilitydriver.TextEmbedCapabilityContract, committed.GetLoadoutId())
	if err != nil || selected == nil {
		t.Fatalf("capture = %+v err=%v", selected, err)
	}
	selected.ModelAssetUse.Release()
	if retainedProofsForTest(svc) != len(asset.GetFiles()) {
		t.Fatalf("completed capture retained %d proofs, want %d", retainedProofsForTest(svc), len(asset.GetFiles()))
	}
	// Idle cleanup retry without cleanup work preserves proofs.
	svc.retryModelAssetCleanupObligations()
	if retainedProofsForTest(svc) != len(asset.GetFiles()) {
		t.Fatal("an idle cleanup retry without cleanup work invalidated admission proofs")
	}
	// Runtime's own inventory changes invalidate cached proofs.
	if err := svc.reclaimUnreferencedModelObjects(); err != nil {
		t.Fatal(err)
	}
	if retainedProofsForTest(svc) != 0 {
		t.Fatal("object reclamation did not invalidate cached admission proofs")
	}
}

func TestComputeFileSHA256ContextStopsWithItsCaller(t *testing.T) {
	path := filepath.Join(t.TempDir(), "payload.bin")
	if err := os.WriteFile(path, make([]byte, 1<<20), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := computeFileSHA256Context(ctx, path); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled hash err = %v", err)
	}
}
