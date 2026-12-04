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

// engineFileIdentity binds a verified canonical regular file to its physical
// file identity (dev/ino on Unix, volume/file-index on Windows), size, and
// modification time.
type engineFileIdentity struct {
	volume          uint64
	index           uint64
	size            int64
	modTimeUnixNano int64
}

type verifiedEngineFileProof struct {
	identity engineFileIdentity
	sha256   string
	assetID  string
}

type verifiedFileProofCache struct {
	mu      sync.RWMutex
	entries map[string]verifiedEngineFileProof
}

func (c *verifiedFileProofCache) get(path string) (verifiedEngineFileProof, bool) {
	c.mu.RLock()
	proof, ok := c.entries[path]
	c.mu.RUnlock()
	return proof, ok
}

func (c *verifiedFileProofCache) setAll(updates map[string]verifiedEngineFileProof) {
	if len(updates) == 0 {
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
	if len(paths) == 0 {
		return
	}
	c.mu.Lock()
	for _, path := range paths {
		delete(c.entries, path)
	}
	c.mu.Unlock()
}

func (c *verifiedFileProofCache) invalidateAsset(modelAssetID string) {
	trimmed := strings.TrimSpace(modelAssetID)
	c.mu.Lock()
	if trimmed == "" {
		c.entries = nil
	} else {
		for path, proof := range c.entries {
			if proof.assetID == trimmed {
				delete(c.entries, path)
			}
		}
	}
	c.mu.Unlock()
}

func (c *verifiedFileProofCache) clear() {
	c.mu.Lock()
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
	if ctx == nil {
		ctx = context.Background()
	}
	if len(bindings) == 0 {
		return modelContentMismatchFailure(fmt.Errorf("captured local invocation has no model files"))
	}
	if cache == nil {
		return validateInvocationModelContentContext(ctx, bindings)
	}
	for _, binding := range bindings {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := validateInvocationBindingWithProofs(ctx, cache, binding); err != nil {
			return err
		}
	}
	return nil
}

func validateInvocationBindingWithProofs(
	ctx context.Context,
	cache *verifiedFileProofCache,
	binding capabilitydriver.InvocationExactBinding,
) error {
	assetID := strings.TrimSpace(binding.ModelAssetID)
	bundleDir := strings.TrimSpace(binding.BundleDir)
	declared := binding.DeclaredFiles
	if bundleDir == "" && len(declared) == 0 {
		path := strings.TrimSpace(binding.AbsolutePath)
		digest, proof, hashed, err := verifyOrHashEngineFile(ctx, cache, path, assetID)
		if err != nil {
			return err
		}
		if !strings.EqualFold(digest, strings.TrimSpace(binding.EntrySHA256)) ||
			!strings.EqualFold("sha256:"+digest, strings.TrimSpace(binding.VerifiedContentID)) {
			cache.evictPaths([]string{path})
			return modelContentMismatchFailure(fmt.Errorf("captured model content identity changed"))
		}
		if hashed {
			cache.setAll(map[string]verifiedEngineFileProof{path: proof})
		}
		return nil
	}
	if bundleDir == "" || len(declared) == 0 || !filepath.IsAbs(bundleDir) || filepath.Clean(bundleDir) != bundleDir {
		return modelContentMismatchFailure(fmt.Errorf("captured model bundle identity is incomplete"))
	}
	bundleInfo, err := os.Lstat(bundleDir)
	if err != nil || !bundleInfo.IsDir() || bundleInfo.Mode()&os.ModeSymlink != 0 {
		if err == nil {
			err = fmt.Errorf("bundle path is not a direct directory")
		}
		return modelContentMismatchFailure(fmt.Errorf("open captured model bundle: %w", err))
	}
	entryRelative, err := filepath.Rel(bundleDir, strings.TrimSpace(binding.AbsolutePath))
	if err != nil || entryRelative == "." || filepath.IsAbs(entryRelative) || entryRelative == ".." || strings.HasPrefix(entryRelative, ".."+string(filepath.Separator)) {
		return modelContentMismatchFailure(fmt.Errorf("captured model entry is outside its bundle"))
	}
	entryRelative = filepath.ToSlash(entryRelative)
	contentHasher := sha256.New()
	fileHashes := make(map[string]string, len(declared))
	checkedPaths := make([]string, 0, len(declared))
	newProofs := make(map[string]verifiedEngineFileProof)
	entryObserved := false
	for _, relative := range declared {
		if err := ctx.Err(); err != nil {
			return err
		}
		clean := filepath.Clean(filepath.FromSlash(relative))
		if relative == "" || filepath.IsAbs(clean) || clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.ToSlash(clean) != relative {
			return modelContentMismatchFailure(fmt.Errorf("captured model bundle has an invalid declared file"))
		}
		if _, exists := fileHashes[relative]; exists {
			return modelContentMismatchFailure(fmt.Errorf("captured model bundle has duplicate declared files"))
		}
		fullPath := filepath.Join(bundleDir, clean)
		checkedPaths = append(checkedPaths, fullPath)
		digest, proof, hashed, err := verifyOrHashEngineFile(ctx, cache, fullPath, assetID)
		if err != nil {
			cache.evictPaths(checkedPaths)
			return err
		}
		if hashed {
			newProofs[fullPath] = proof
		}
		fileHashes[relative] = digest
		decoded, _ := hex.DecodeString(digest)
		_, _ = contentHasher.Write(decoded)
		if relative == entryRelative {
			entryObserved = true
			if !strings.EqualFold(digest, strings.TrimSpace(binding.EntrySHA256)) {
				cache.evictPaths(checkedPaths)
				return modelContentMismatchFailure(fmt.Errorf("captured model entry content changed"))
			}
		}
	}
	if !entryObserved {
		cache.evictPaths(checkedPaths)
		return modelContentMismatchFailure(fmt.Errorf("captured model entry is not declared"))
	}
	contentDigest := fileHashes[declared[0]]
	if len(declared) > 1 {
		contentDigest = hex.EncodeToString(contentHasher.Sum(nil))
	}
	if !strings.EqualFold("sha256:"+contentDigest, strings.TrimSpace(binding.VerifiedContentID)) {
		cache.evictPaths(checkedPaths)
		return modelContentMismatchFailure(fmt.Errorf("captured model bundle content identity changed"))
	}
	if err := modelassetintegrity.ValidateDeclaredPayloadSet(bundleDir, declared); err != nil {
		cache.evictPaths(checkedPaths)
		return modelContentMismatchFailure(err)
	}
	cache.setAll(newProofs)
	return nil
}

func verifyOrHashEngineFile(
	ctx context.Context,
	cache *verifiedFileProofCache,
	path string,
	assetID string,
) (string, verifiedEngineFileProof, bool, error) {
	identity, err := engineFileIdentityOf(path)
	if err != nil {
		return "", verifiedEngineFileProof{}, false, modelContentMismatchFailure(fmt.Errorf("open captured model content: %w", err))
	}
	if proof, ok := cache.get(path); ok && proof.identity == identity && proof.sha256 != "" {
		return proof.sha256, proof, false, nil
	}
	digest, err := hashInvocationContentFileContext(ctx, path)
	if err != nil {
		return "", verifiedEngineFileProof{}, false, err
	}
	afterIdentity, err := engineFileIdentityOf(path)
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
