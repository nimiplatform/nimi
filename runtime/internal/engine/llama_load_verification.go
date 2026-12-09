// @nimi-authority: rule.nimi.runtime.local-compute.r100

package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/modelassetintegrity"
)

const modelContentMismatchGuidance = "re-import or repair the local model asset before retrying"

func modelContentMismatchFailure(err error) error {
	return executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("%w; %s", err, modelContentMismatchGuidance))
}

// VerifiedFileProof binds one canonical regular model file's physical identity
// (dev/ino on Unix, volume/file-index on Windows), size, modification time,
// and strong SHA-256 digest so execution hosts can reuse a prior strong proof
// without re-reading unchanged files on cold start or repeated invocations.
type VerifiedFileProof struct {
	Path            string
	Volume          uint64
	Index           uint64
	Size            int64
	ModTimeUnixNano int64
	FileStamp       string
	SHA256          string
	ModelAssetID    string
}

// engineFileIdentity binds a verified canonical regular file to its physical
// file identity (dev/ino on Unix, volume/file-index on Windows), size, and
// modification time.
type engineFileIdentity struct {
	volume          uint64
	index           uint64
	size            int64
	modTimeUnixNano int64
	fileStamp       string
}

type verifiedEngineFileProof struct {
	identity engineFileIdentity
	sha256   string
	assetID  string
}

type verifiedFileProofCache struct {
	pins     modelassetintegrity.FilePins
	mu       sync.RWMutex
	entries  map[string]verifiedEngineFileProof
	hashFile func(context.Context, string) (string, error)
}

func (c *verifiedFileProofCache) identity(path string) (engineFileIdentity, error) {
	id, err := engineFileIdentityOf(path)
	if err != nil || id.fileStamp != "" {
		return id, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return id, err
	}
	id.fileStamp, err = c.pins.Observe(path, info)
	return id, err
}

func (c *verifiedFileProofCache) get(path string) (verifiedEngineFileProof, bool) {
	if c == nil {
		return verifiedEngineFileProof{}, false
	}
	c.mu.RLock()
	proof, ok := c.entries[path]
	c.mu.RUnlock()
	return proof, ok
}

func (c *verifiedFileProofCache) hash(ctx context.Context, path string) (string, error) {
	var hasher func(context.Context, string) (string, error)
	if c != nil {
		c.mu.RLock()
		hasher = c.hashFile
		c.mu.RUnlock()
	}
	if hasher != nil {
		return hasher(ctx, path)
	}
	return hashInvocationContentFileContext(ctx, path)
}

func (c *verifiedFileProofCache) seed(proofs ...VerifiedFileProof) {
	if c == nil || len(proofs) == 0 {
		return
	}
	updates := make(map[string]verifiedEngineFileProof, len(proofs))
	for _, proof := range proofs {
		path := filepath.Clean(strings.TrimSpace(proof.Path))
		digest := strings.ToLower(strings.TrimSpace(proof.SHA256))
		if path == "" || !filepath.IsAbs(path) || len(digest) != 64 || proof.Size < 0 || modelassetintegrity.PersistentStamp(proof.FileStamp) == "" || (proof.Volume == 0 && proof.Index == 0) {
			continue
		}
		if _, err := hex.DecodeString(digest); err != nil {
			continue
		}
		updates[path] = verifiedEngineFileProof{
			identity: engineFileIdentity{
				volume:          proof.Volume,
				index:           proof.Index,
				size:            proof.Size,
				modTimeUnixNano: proof.ModTimeUnixNano,
				fileStamp:       proof.FileStamp,
			},
			sha256:  digest,
			assetID: strings.TrimSpace(proof.ModelAssetID),
		}
	}
	c.setAll(updates)
}

func (c *verifiedFileProofCache) setAll(updates map[string]verifiedEngineFileProof) {
	if c == nil || len(updates) == 0 {
		return
	}
	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[string]verifiedEngineFileProof, len(updates))
	}
	for path, proof := range updates {
		c.entries[path] = proof
	}
	c.mu.Unlock()
}

func (c *verifiedFileProofCache) evictPaths(paths []string) {
	if c == nil || len(paths) == 0 {
		return
	}
	c.mu.Lock()
	for _, path := range paths {
		c.pins.Drop(path)
		delete(c.entries, path)
	}
	c.mu.Unlock()
}

func (c *verifiedFileProofCache) invalidateAsset(modelAssetID string) {
	if c == nil {
		return
	}
	trimmed := strings.TrimSpace(modelAssetID)
	c.mu.Lock()
	if trimmed == "" {
		c.pins.Clear()
		c.entries = nil
	} else {
		for path, proof := range c.entries {
			if proof.assetID == trimmed {
				c.pins.Drop(path)
				delete(c.entries, path)
			}
		}
	}
	c.mu.Unlock()
}

func (c *verifiedFileProofCache) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.pins.Clear()
	c.entries = nil
	c.mu.Unlock()
}

// verifiedLlamaModelResidency proves that one exact live supervised llama-server
// process instance is serving a verified captured model file set and has not
// been invalidated by exit, crash, restart, stop, model switch, or managed
// model mutation.
type verifiedLlamaModelResidency struct {
	processInstanceID    string
	supervisorInstanceID string
	processKey           string
	modelFiles           []capabilitydriver.InvocationExactBinding
	invalidationGen      uint64
}

func cloneInvocationExactBindings(bindings []capabilitydriver.InvocationExactBinding) []capabilitydriver.InvocationExactBinding {
	if len(bindings) == 0 {
		return nil
	}
	cloned := make([]capabilitydriver.InvocationExactBinding, len(bindings))
	for index, binding := range bindings {
		cloned[index] = binding
		if len(binding.DeclaredFiles) > 0 {
			cloned[index].DeclaredFiles = append([]string(nil), binding.DeclaredFiles...)
		}
	}
	return cloned
}

func equalInvocationModelFiles(left []capabilitydriver.InvocationExactBinding, right []capabilitydriver.InvocationExactBinding) bool {
	if len(left) == 0 || len(left) != len(right) {
		return false
	}
	for index := range left {
		a := left[index]
		b := right[index]
		if a.RequirementID != b.RequirementID ||
			a.ModelAssetID != b.ModelAssetID ||
			a.AbsolutePath != b.AbsolutePath ||
			a.BundleDir != b.BundleDir ||
			!strings.EqualFold(strings.TrimSpace(a.VerifiedContentID), strings.TrimSpace(b.VerifiedContentID)) ||
			!strings.EqualFold(strings.TrimSpace(a.EntrySHA256), strings.TrimSpace(b.EntrySHA256)) ||
			!slices.Equal(a.DeclaredFiles, b.DeclaredFiles) {
			return false
		}
	}
	return true
}

func modelFilesReferenceAsset(bindings []capabilitydriver.InvocationExactBinding, modelAssetID string) bool {
	trimmed := strings.TrimSpace(modelAssetID)
	if trimmed == "" {
		return false
	}
	for _, binding := range bindings {
		if strings.TrimSpace(binding.ModelAssetID) == trimmed {
			return true
		}
	}
	return false
}

// executionHostModelFilesCanonical reports whether every path in the captured
// model file set is canonical, absolute, and non-escaping across macOS, Linux,
// and Windows.
func executionHostModelFilesCanonical(bindings []capabilitydriver.InvocationExactBinding) bool {
	if len(bindings) == 0 {
		return false
	}
	for _, binding := range bindings {
		absPath := strings.TrimSpace(binding.AbsolutePath)
		if absPath == "" || !filepath.IsAbs(absPath) || filepath.Clean(absPath) != absPath {
			return false
		}
		bundleDir := strings.TrimSpace(binding.BundleDir)
		declared := binding.DeclaredFiles
		if bundleDir == "" && len(declared) == 0 {
			continue
		}
		if bundleDir == "" || len(declared) == 0 || !filepath.IsAbs(bundleDir) || filepath.Clean(bundleDir) != bundleDir {
			return false
		}
		for _, relative := range declared {
			clean := filepath.Clean(filepath.FromSlash(relative))
			if relative == "" || filepath.IsAbs(clean) || clean == "." || clean == ".." ||
				strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.ToSlash(clean) != relative {
				return false
			}
		}
	}
	return true
}

// llamaTextProcessArgsAllowWarmSkip guards against any llama-server launch
// mode that may dynamically load or reopen model weights or adapters after
// startup (router mode, dynamic LoRA, or control vectors). Fixed single-model
// modes (including text.generate, --embedding/--embeddings, and --reranking)
// keep the loaded model resident and allow warm same-instance reuse across all
// platforms.
func llamaTextProcessArgsAllowWarmSkip(args []string) bool {
	if len(args) == 0 {
		return false
	}
	for _, raw := range args {
		flag := strings.ToLower(strings.TrimSpace(raw))
		if idx := strings.IndexByte(flag, '='); idx >= 0 {
			flag = flag[:idx]
		}
		switch flag {
		case "--models-dir", "--models-preset",
			"--lora", "--lora-scaled", "--lora-init-without-apply",
			"--control-vector", "--control-vector-scaled":
			return false
		}
	}
	return true
}

// validateInvocationModelContentWithProofs verifies every binding using
// canonical path plus file identity (dev/ino or volume/index, size, mtime) when
// a prior strong SHA-256 proof stands in cache, and falls back to strong
// SHA-256 verification on cold, invalidated, or modified files.
func validateInvocationModelContentWithProofs(
	ctx context.Context,
	cache *verifiedFileProofCache,
	bindings []capabilitydriver.InvocationExactBinding,
) error {
	_, err := sealInvocationModelContentWithProofs(ctx, cache, bindings)
	return err
}

// sealInvocationModelContentWithProofs is the single-track model content
// verification seam shared by all execution hosts. EntrySHA256 protects the
// selected entry while VerifiedContentID seals every declared file in manifest
// order. When cache is non-nil and holds a matching physical file identity
// proof (volume/index, size, mtime), the verified digest is reused without
// re-reading the file; any changed, uncached, or invalidated file is hashed
// directly and fails closed on mismatch.
func sealInvocationModelContentWithProofs(
	ctx context.Context,
	cache *verifiedFileProofCache,
	bindings []capabilitydriver.InvocationExactBinding,
) ([]invocationModelContentSeal, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(bindings) == 0 {
		return nil, modelContentMismatchFailure(fmt.Errorf("captured local invocation has no model files"))
	}
	seals := make([]invocationModelContentSeal, 0, len(bindings))
	for _, binding := range bindings {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		seal, err := sealInvocationBindingWithProofs(ctx, cache, binding)
		if err != nil {
			return nil, err
		}
		seals = append(seals, seal)
	}
	return seals, nil
}

func sealInvocationBindingWithProofs(
	ctx context.Context,
	cache *verifiedFileProofCache,
	binding capabilitydriver.InvocationExactBinding,
) (invocationModelContentSeal, error) {
	assetID := strings.TrimSpace(binding.ModelAssetID)
	bundleDir := strings.TrimSpace(binding.BundleDir)
	declared := binding.DeclaredFiles
	if bundleDir == "" && len(declared) == 0 {
		path := strings.TrimSpace(binding.AbsolutePath)
		digest, proof, hashed, err := verifyOrHashEngineFile(ctx, cache, path, assetID)
		if err != nil {
			return invocationModelContentSeal{}, err
		}
		if !strings.EqualFold(digest, strings.TrimSpace(binding.EntrySHA256)) ||
			!strings.EqualFold("sha256:"+digest, strings.TrimSpace(binding.VerifiedContentID)) {
			cache.evictPaths([]string{path})
			return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model content identity changed"))
		}
		if hashed {
			cache.setAll(map[string]verifiedEngineFileProof{path: proof})
		}
		fileIdentities := map[string]engineFileIdentity{}
		if proof.identity.index != 0 || proof.identity.volume != 0 {
			fileIdentities[filepath.Base(binding.AbsolutePath)] = proof.identity
		}
		return invocationModelContentSeal{
			declaredFileSHA256:     map[string]string{filepath.Base(binding.AbsolutePath): digest},
			declaredFileIdentities: fileIdentities,
		}, nil
	}
	if bundleDir == "" || len(declared) == 0 || !filepath.IsAbs(bundleDir) || filepath.Clean(bundleDir) != bundleDir {
		return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model bundle identity is incomplete"))
	}
	bundleInfo, err := os.Lstat(bundleDir)
	if err != nil || !bundleInfo.IsDir() || bundleInfo.Mode()&os.ModeSymlink != 0 {
		if err == nil {
			err = fmt.Errorf("bundle path is not a direct directory")
		}
		return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("open captured model bundle: %w", err))
	}
	entryRelative, err := filepath.Rel(bundleDir, strings.TrimSpace(binding.AbsolutePath))
	if err != nil || entryRelative == "." || filepath.IsAbs(entryRelative) || entryRelative == ".." || strings.HasPrefix(entryRelative, ".."+string(filepath.Separator)) {
		return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model entry is outside its bundle"))
	}
	entryRelative = filepath.ToSlash(entryRelative)
	contentHasher := sha256.New()
	fileHashes := make(map[string]string, len(declared))
	fileIdentities := make(map[string]engineFileIdentity, len(declared))
	checkedPaths := make([]string, 0, len(declared))
	newProofs := make(map[string]verifiedEngineFileProof)
	entryObserved := false
	for _, relative := range declared {
		if err := ctx.Err(); err != nil {
			return invocationModelContentSeal{}, err
		}
		clean := filepath.Clean(filepath.FromSlash(relative))
		if relative == "" || filepath.IsAbs(clean) || clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.ToSlash(clean) != relative {
			return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model bundle has an invalid declared file"))
		}
		if _, exists := fileHashes[relative]; exists {
			return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model bundle has duplicate declared files"))
		}
		fullPath := filepath.Join(bundleDir, clean)
		checkedPaths = append(checkedPaths, fullPath)
		digest, proof, hashed, err := verifyOrHashEngineFile(ctx, cache, fullPath, assetID)
		if err != nil {
			cache.evictPaths(checkedPaths)
			return invocationModelContentSeal{}, err
		}
		if hashed {
			newProofs[fullPath] = proof
		}
		fileHashes[relative] = digest
		if proof.identity.index != 0 || proof.identity.volume != 0 {
			fileIdentities[relative] = proof.identity
		}
		decoded, _ := hex.DecodeString(digest)
		_, _ = contentHasher.Write(decoded)
		if relative == entryRelative {
			entryObserved = true
			if !strings.EqualFold(digest, strings.TrimSpace(binding.EntrySHA256)) {
				cache.evictPaths(checkedPaths)
				return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model entry content changed"))
			}
		}
	}
	if !entryObserved {
		cache.evictPaths(checkedPaths)
		return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model entry is not declared"))
	}
	contentDigest := fileHashes[declared[0]]
	if len(declared) > 1 {
		contentDigest = hex.EncodeToString(contentHasher.Sum(nil))
	}
	if !strings.EqualFold("sha256:"+contentDigest, strings.TrimSpace(binding.VerifiedContentID)) {
		cache.evictPaths(checkedPaths)
		return invocationModelContentSeal{}, modelContentMismatchFailure(fmt.Errorf("captured model bundle content identity changed"))
	}
	if err := modelassetintegrity.ValidateDeclaredPayloadSet(bundleDir, declared); err != nil {
		cache.evictPaths(checkedPaths)
		return invocationModelContentSeal{}, modelContentMismatchFailure(err)
	}
	cache.setAll(newProofs)
	return invocationModelContentSeal{
		declaredFileSHA256:     fileHashes,
		declaredFileIdentities: fileIdentities,
	}, nil
}

func verifyOrHashEngineFile(
	ctx context.Context,
	cache *verifiedFileProofCache,
	path string,
	assetID string,
) (string, verifiedEngineFileProof, bool, error) {
	if cache == nil {
		beforeIdentity, idErr := engineFileIdentityOf(path)
		digest, err := hashInvocationContentFileContext(ctx, path)
		if err != nil {
			return "", verifiedEngineFileProof{}, false, err
		}
		var proof verifiedEngineFileProof
		if idErr == nil {
			if afterIdentity, afterErr := engineFileIdentityOf(path); afterErr == nil && afterIdentity == beforeIdentity {
				proof = verifiedEngineFileProof{
					identity: afterIdentity,
					sha256:   strings.ToLower(strings.TrimSpace(digest)),
					assetID:  assetID,
				}
			}
		}
		return digest, proof, false, nil
	}
	identity, err := cache.identity(path)
	if err != nil {
		return "", verifiedEngineFileProof{}, false, modelContentMismatchFailure(fmt.Errorf("open captured model content: %w", err))
	}
	if proof, ok := cache.get(path); ok && proof.identity == identity && proof.sha256 != "" {
		return proof.sha256, proof, false, nil
	}
	digest, err := cache.hash(ctx, path)
	if err != nil {
		return "", verifiedEngineFileProof{}, false, err
	}
	afterIdentity, err := cache.identity(path)
	if err != nil {
		return "", verifiedEngineFileProof{}, false, modelContentMismatchFailure(fmt.Errorf("open captured model content: %w", err))
	}
	if afterIdentity != identity {
		return "", verifiedEngineFileProof{}, false, modelContentMismatchFailure(fmt.Errorf("captured model file changed during verification"))
	}
	return digest, verifiedEngineFileProof{
		identity: identity,
		sha256:   strings.ToLower(strings.TrimSpace(digest)),
		assetID:  assetID,
	}, true, nil
}
