package engine

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// SherpaFileIdentity records the verified on-disk file snapshot captured
// alongside strong SHA-256 verification for fast hot-path tamper detection.
type SherpaFileIdentity struct {
	Size            int64  `json:"size"`
	ModTimeUnixNano int64  `json:"mtime_unix_nano"`
	FileIdentity    string `json:"file_identity"`
}

// RegistryEntry records a managed engine binary.
type RegistryEntry struct {
	Engine               EngineKind                    `json:"engine"`
	Version              string                        `json:"version"`
	BinaryPath           string                        `json:"binary_path"`
	SHA256               string                        `json:"sha256,omitempty"`
	ExecutionSHA256      string                        `json:"execution_sha256,omitempty"`
	BinarySHA256         string                        `json:"binary_sha256,omitempty"`
	AudioCppFileSHA256   map[string]string             `json:"audio_cpp_file_sha256,omitempty"`
	PackageFileSHA256    map[string]string             `json:"package_file_sha256,omitempty"`
	SherpaFileSHA256     map[string]string             `json:"sherpa_file_sha256,omitempty"`
	SherpaFileIdentities map[string]SherpaFileIdentity `json:"sherpa_file_identities,omitempty"`
	Platform             string                        `json:"platform"`
	AssetName            string                        `json:"asset_name,omitempty"`
	AcceleratorPlane     string                        `json:"accelerator_plane,omitempty"`
	InstalledAt          string                        `json:"installed_at"`
}

// Registry manages the on-disk engine binary inventory.
type Registry struct {
	mu              sync.RWMutex
	path            string
	root            string
	entries         map[string]*RegistryEntry // key: "engine/version"
	pendingRebases  map[string]struct{}
	conflictEntries map[string][]*RegistryEntry
	loadConflict    string
}

type RegistryConflict struct {
	Reference string
	Reason    string
}

// NewRegistry creates or loads a registry from the given directory.
// The registry file is stored at dir/registry.json.
func NewRegistry(dir string) (*Registry, error) {
	return openRegistry(dir, filepath.Join(dir, "registry.json"))
}

func openRegistry(dir, path string) (*Registry, error) {
	r := &Registry{
		path:            path,
		root:            filepath.Clean(dir),
		entries:         make(map[string]*RegistryEntry),
		pendingRebases:  make(map[string]struct{}),
		conflictEntries: make(map[string][]*RegistryEntry),
	}

	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return r, nil
		}
		return nil, fmt.Errorf("read engine registry: %w", err)
	}

	if len(data) == 0 {
		return r, nil
	}

	var entries []*RegistryEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		r.loadConflict = "ENGINE_REGISTRY_DOCUMENT_INVALID"
		return r, nil
	}
	grouped := make(map[string][]*RegistryEntry)
	for _, e := range entries {
		if e == nil {
			r.loadConflict = "ENGINE_REGISTRY_ENTRY_INVALID"
			continue
		}
		key := registryKey(e.Engine, e.Version)
		grouped[key] = append(grouped[key], cloneRegistryEntry(e))
	}
	for key, candidates := range grouped {
		if len(candidates) != 1 {
			r.conflictEntries[key] = candidates
			continue
		}
		e := cloneRegistryEntry(candidates[0])
		resolved, changed, resolveErr := resolveRegistryBinaryPath(r.root, e)
		if resolveErr != nil {
			r.conflictEntries[key] = candidates
			continue
		}
		e.BinaryPath = resolved
		if changed {
			r.pendingRebases[key] = struct{}{}
		}
		r.entries[key] = e
	}
	return r, nil
}

func (r *Registry) Conflicts() []RegistryConflict {
	if r == nil {
		return nil
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	result := make([]RegistryConflict, 0, len(r.conflictEntries)+1)
	if r.loadConflict != "" {
		result = append(result, RegistryConflict{Reference: "registry.json", Reason: r.loadConflict})
	}
	for key := range r.conflictEntries {
		result = append(result, RegistryConflict{Reference: key, Reason: "ENGINE_REGISTRY_IDENTITY_CONFLICT"})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Reference < result[j].Reference })
	return result
}

// commitPendingRebases persists loader-resolved legacy locators only from the
// Check & Sync owner pass. The returned keys remain available for explicit
// change=rebased reporting even after the durable write succeeds.
func (r *Registry) commitPendingRebases() (map[string]struct{}, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	pending := make(map[string]struct{}, len(r.pendingRebases))
	for key := range r.pendingRebases {
		pending[key] = struct{}{}
	}
	if len(pending) == 0 {
		return pending, nil
	}
	if err := r.persist(); err != nil {
		return pending, err
	}
	r.pendingRebases = make(map[string]struct{})
	return pending, nil
}

// Get returns the registry entry for the given engine and version, or nil.
func (r *Registry) Get(engine EngineKind, version string) *RegistryEntry {
	r.mu.RLock()
	defer r.mu.RUnlock()
	key := registryKey(engine, version)
	if _, pending := r.pendingRebases[key]; pending {
		return nil
	}
	return cloneRegistryEntry(r.entries[key])
}

func (r *Registry) PendingRebase(engine EngineKind, version string) bool {
	if r == nil {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, pending := r.pendingRebases[registryKey(engine, version)]
	return pending
}

// ConflictReason reports an owner-scoped registry conflict without collapsing
// it into a missing entry. Materializers use this before any download or
// promotion so ambiguous inventory remains inert until Check & Sync reports it.
func (r *Registry) ConflictReason(engine EngineKind, version string) string {
	if r == nil {
		return "ENGINE_REGISTRY_UNAVAILABLE"
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.loadConflict != "" {
		return r.loadConflict
	}
	if _, conflict := r.conflictEntries[registryKey(engine, version)]; conflict {
		return "ENGINE_REGISTRY_IDENTITY_CONFLICT"
	}
	return ""
}

// Put stores or updates a registry entry and persists to disk.
func (r *Registry) Put(entry *RegistryEntry) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.pendingRebases) > 0 {
		return errors.New("engine registry requires Check & Sync reconciliation before mutation")
	}
	if r.loadConflict != "" {
		return errors.New("engine registry document requires owner reconciliation")
	}

	cloned := cloneRegistryEntry(entry)
	if cloned == nil {
		return errors.New("engine registry entry is required")
	}
	if _, conflict := r.conflictEntries[registryKey(cloned.Engine, cloned.Version)]; conflict {
		return errors.New("engine registry identity requires owner reconciliation")
	}
	if strings.TrimSpace(cloned.BinaryPath) != "" {
		resolved, changed, err := resolveRegistryBinaryPath(r.root, cloned)
		if err != nil || !filepath.IsAbs(resolved) || changed {
			return fmt.Errorf("engine registry binary must match its owner identity and fixed environments layout")
		}
		cloned.BinaryPath = resolved
	}
	key := registryKey(cloned.Engine, cloned.Version)
	previous, existed := r.entries[key]
	r.entries[key] = cloned
	if err := r.persist(); err != nil {
		if existed {
			r.entries[key] = previous
		} else {
			delete(r.entries, key)
		}
		return err
	}
	return nil
}

// Remove deletes a registry entry and persists to disk.
func (r *Registry) Remove(engine EngineKind, version string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.pendingRebases) > 0 {
		return errors.New("engine registry requires Check & Sync reconciliation before mutation")
	}
	if r.loadConflict != "" {
		return errors.New("engine registry document requires owner reconciliation")
	}
	if _, conflict := r.conflictEntries[registryKey(engine, version)]; conflict {
		return errors.New("engine registry identity requires owner reconciliation")
	}

	key := registryKey(engine, version)
	previous, existed := r.entries[key]
	delete(r.entries, key)
	if err := r.persist(); err != nil {
		if existed {
			r.entries[key] = previous
		}
		return err
	}
	return nil
}

// List returns all registry entries.
func (r *Registry) List() []*RegistryEntry {
	r.mu.RLock()
	defer r.mu.RUnlock()

	result := make([]*RegistryEntry, 0, len(r.entries))
	for _, e := range r.entries {
		result = append(result, cloneRegistryEntry(e))
	}
	return result
}

func cloneRegistryEntry(entry *RegistryEntry) *RegistryEntry {
	if entry == nil {
		return nil
	}
	cloned := *entry
	if entry.AudioCppFileSHA256 != nil {
		cloned.AudioCppFileSHA256 = make(map[string]string, len(entry.AudioCppFileSHA256))
		for name, digest := range entry.AudioCppFileSHA256 {
			cloned.AudioCppFileSHA256[name] = digest
		}
	}
	if entry.PackageFileSHA256 != nil {
		cloned.PackageFileSHA256 = make(map[string]string, len(entry.PackageFileSHA256))
		for name, digest := range entry.PackageFileSHA256 {
			cloned.PackageFileSHA256[name] = digest
		}
	}
	if entry.SherpaFileSHA256 != nil {
		cloned.SherpaFileSHA256 = make(map[string]string, len(entry.SherpaFileSHA256))
		for name, digest := range entry.SherpaFileSHA256 {
			cloned.SherpaFileSHA256[name] = digest
		}
	}
	if entry.SherpaFileIdentities != nil {
		cloned.SherpaFileIdentities = make(map[string]SherpaFileIdentity, len(entry.SherpaFileIdentities))
		for name, identity := range entry.SherpaFileIdentities {
			cloned.SherpaFileIdentities[name] = identity
		}
	}
	return &cloned
}

func (r *Registry) persist() error {
	if r.loadConflict != "" {
		return errors.New("engine registry document requires owner reconciliation")
	}
	entries := make([]*RegistryEntry, 0, len(r.entries))
	for _, e := range r.entries {
		cloned := cloneRegistryEntry(e)
		if strings.TrimSpace(cloned.BinaryPath) != "" {
			relative, err := filepath.Rel(r.root, cloned.BinaryPath)
			if err != nil || filepath.IsAbs(relative) || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
				return fmt.Errorf("engine registry binary escaped environments root")
			}
			cloned.BinaryPath = filepath.ToSlash(relative)
		}
		entries = append(entries, cloned)
	}
	for _, conflicts := range r.conflictEntries {
		for _, entry := range conflicts {
			entries = append(entries, cloneRegistryEntry(entry))
		}
	}

	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal engine registry: %w", err)
	}

	if err := os.MkdirAll(filepath.Dir(r.path), 0o755); err != nil {
		return fmt.Errorf("create engine registry directory: %w", err)
	}
	if err := ensureSharedOwnedDirMode(filepath.Dir(r.path)); err != nil {
		return fmt.Errorf("prepare engine registry directory: %w", err)
	}

	tmpPath := r.path + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o644); err != nil {
		return fmt.Errorf("write engine registry temp: %w", err)
	}
	if err := os.Chmod(tmpPath, 0o644); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("prepare shared engine registry: %w", err)
	}
	if err := os.Rename(tmpPath, r.path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename engine registry: %w", err)
	}
	return nil
}

func resolveRegistryBinaryPath(root string, entry *RegistryEntry) (string, bool, error) {
	root = filepath.Clean(strings.TrimSpace(root))
	if entry == nil {
		return "", false, errors.New("engine registry entry is required")
	}
	expected, known, err := registryBinaryPathForOwnerIdentity(root, entry.Engine, entry.Version)
	if err != nil {
		return "", false, err
	}
	value := strings.TrimSpace(entry.BinaryPath)
	if !known {
		if value == "" {
			return "", false, nil
		}
		// Registry identities without an owner-defined layout are retained as
		// inventory intent, but their private path cannot be reinterpreted.
		return "", true, nil
	}
	if value == "" {
		return expected, true, nil
	}
	if !filepath.IsAbs(value) {
		cleaned := filepath.Clean(filepath.FromSlash(value))
		if cleaned == "." || cleaned == ".." || filepath.IsAbs(cleaned) || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
			return "", false, errors.New("engine registry binary locator is invalid")
		}
		resolved := filepath.Join(root, cleaned)
		return expected, !sameManagedPath(resolved, expected), nil
	}
	cleaned := filepath.Clean(value)
	return expected, !sameManagedPath(cleaned, expected), nil
}

func registryBinaryPathForOwnerIdentity(root string, kind EngineKind, version string) (string, bool, error) {
	version = strings.TrimSpace(version)
	if version == "" || version == "." || version == ".." || filepath.Base(version) != version || strings.ContainsAny(version, `/\`) {
		return "", false, errors.New("engine registry version identity is invalid")
	}
	switch kind {
	case EngineLlama:
		return filepath.Join(root, string(EngineLlama), version, llamaBinaryName()), true, nil
	case EngineMLX:
		return filepath.Join(root, string(EngineMLX), version, MLXRunnerExecutableName), true, nil
	case EngineAudioCPP:
		identity, err := AudioCppPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
		if err != nil {
			return "", false, err
		}
		return filepath.Join(root, string(EngineAudioCPP), version, identity.ExecutableName), true, nil
	case EngineONNXRuntime:
		identity, err := ONNXRuntimePackageForPlatform(currentGOOS() + "/" + currentGOARCH())
		if err != nil {
			return "", false, err
		}
		return filepath.Join(root, string(EngineONNXRuntime), version, identity.LibraryName), true, nil
	case EngineSherpaONNX:
		identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
		if err != nil {
			return "", false, err
		}
		return filepath.Join(root, string(EngineSherpaONNX), version, identity.PrimaryLibraryName), true, nil
	default:
		return "", false, nil
	}
}

type verifiedLlamaBundleProof struct {
	binarySHA256    string
	executionSHA256 string
	snapshot        string
}

type llamaLoaderBundleCache struct {
	mu      sync.RWMutex
	entries map[string]verifiedLlamaBundleProof
	hashes  int64 // incremented on full bundle SHA-256 computation (for tests)
}

func (c *llamaLoaderBundleCache) get(dir string) (verifiedLlamaBundleProof, bool) {
	if c == nil {
		return verifiedLlamaBundleProof{}, false
	}
	c.mu.RLock()
	proof, ok := c.entries[dir]
	c.mu.RUnlock()
	return proof, ok
}

func (c *llamaLoaderBundleCache) set(dir string, proof verifiedLlamaBundleProof) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[string]verifiedLlamaBundleProof)
	}
	c.entries[dir] = proof
	c.mu.Unlock()
}

func (c *llamaLoaderBundleCache) delete(dir string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	delete(c.entries, dir)
	c.mu.Unlock()
}

func (c *llamaLoaderBundleCache) recordHash() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.hashes++
	c.mu.Unlock()
}

func (c *llamaLoaderBundleCache) hashCount() int64 {
	if c == nil {
		return 0
	}
	c.mu.RLock()
	n := c.hashes
	c.mu.RUnlock()
	return n
}

func llamaLoaderFile(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".dll", ".dylib", ".metal", ".metallib":
		return true
	}
	return name == llamaBinaryName()
}

func snapshotLlamaLoaderBundle(root *os.Root, dir string, entries []fs.DirEntry) (string, error) {
	var b strings.Builder
	for _, entry := range entries {
		name := entry.Name()
		if !llamaLoaderFile(name) {
			continue
		}
		if entry.Type()&os.ModeSymlink != 0 {
			link, err := root.Readlink(name)
			if err != nil || filepath.Base(link) != link || !llamaLoaderFile(link) {
				return "", fmt.Errorf("invalid llama library link %s", name)
			}
			_, _ = fmt.Fprintf(&b, "%s\x00l:%s\x00", name, link)
			continue
		}
		if !entry.Type().IsRegular() {
			return "", ErrEngineBinaryHashMismatch
		}
		id, err := engineFileIdentityOf(filepath.Join(dir, name))
		if err != nil {
			return "", err
		}
		_, _ = fmt.Fprintf(&b, "%s\x00f:%d:%d:%d:%d\x00", name, id.volume, id.index, id.size, id.modTimeUnixNano)
	}
	return b.String(), nil
}

func computeLlamaLoaderBundleHashes(dir string, binaryName string) (binarySHA string, executionSHA string, err error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = root.Close() }()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return "", "", err
	}
	bundle := sha256.New()
	for _, entry := range entries {
		name := entry.Name()
		if !llamaLoaderFile(name) {
			continue
		}
		var record string
		if entry.Type()&os.ModeSymlink != 0 {
			link, linkErr := root.Readlink(name)
			if linkErr != nil || filepath.Base(link) != link || !llamaLoaderFile(link) {
				return "", "", fmt.Errorf("invalid llama library link %s", name)
			}
			record = "l:" + link
		} else {
			if !entry.Type().IsRegular() {
				return "", "", ErrEngineBinaryHashMismatch
			}
			input, openErr := root.Open(name)
			if openErr != nil {
				return "", "", openErr
			}
			sum := sha256.New()
			_, copyErr := io.Copy(sum, input)
			closeErr := input.Close()
			if copyErr != nil {
				return "", "", copyErr
			}
			if closeErr != nil {
				return "", "", closeErr
			}
			fileDigest := hex.EncodeToString(sum.Sum(nil))
			if name == binaryName {
				binarySHA = fileDigest
			}
			record = "f:" + fileDigest
		}
		_, _ = fmt.Fprintf(bundle, "%s\x00%s\x00", name, record)
	}
	if binarySHA == "" {
		return "", "", errors.New("llama registry binary is unavailable")
	}
	return binarySHA, hex.EncodeToString(bundle.Sum(nil)), nil
}

func verifyLlamaLoaderBundleWithCache(cache *llamaLoaderBundleCache, binaryPath string, expectedBinarySHA256 string, expectedExecutionSHA256 string) error {
	cleanBinary := filepath.Clean(strings.TrimSpace(binaryPath))
	dir := filepath.Dir(cleanBinary)
	binaryName := filepath.Base(cleanBinary)
	expectedBin := strings.ToLower(strings.TrimSpace(expectedBinarySHA256))
	expectedExec := strings.ToLower(strings.TrimSpace(expectedExecutionSHA256))

	info, err := os.Lstat(cleanBinary)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		cache.delete(dir)
		return errors.New("llama registry binary is unavailable")
	}

	root, err := os.OpenRoot(dir)
	if err != nil {
		cache.delete(dir)
		return errors.New("llama registry binary directory is unavailable")
	}
	entries, readErr := fs.ReadDir(root.FS(), ".")
	if readErr != nil {
		_ = root.Close()
		cache.delete(dir)
		return readErr
	}
	beforeSnap, snapErr := snapshotLlamaLoaderBundle(root, dir, entries)
	_ = root.Close()
	if snapErr != nil {
		cache.delete(dir)
		return snapErr
	}
	if proof, ok := cache.get(dir); ok && proof.snapshot == beforeSnap && proof.binarySHA256 == expectedBin && proof.executionSHA256 == expectedExec {
		return nil
	}

	cache.recordHash()
	actualBin, actualExec, err := computeLlamaLoaderBundleHashes(dir, binaryName)
	if err != nil {
		cache.delete(dir)
		return err
	}
	if !strings.EqualFold(actualBin, expectedBin) {
		cache.delete(dir)
		return errors.New("llama registry binary SHA-256 evidence does not match")
	}
	if !strings.EqualFold(actualExec, expectedExec) {
		cache.delete(dir)
		return fmt.Errorf("%w: llama loader bundle SHA-256 evidence does not match", ErrEngineBinaryHashMismatch)
	}

	rootAfter, err := os.OpenRoot(dir)
	if err == nil {
		if entriesAfter, rErr := fs.ReadDir(rootAfter.FS(), "."); rErr == nil {
			if afterSnap, sErr := snapshotLlamaLoaderBundle(rootAfter, dir, entriesAfter); sErr == nil && afterSnap == beforeSnap {
				cache.set(dir, verifiedLlamaBundleProof{
					binarySHA256:    expectedBin,
					executionSHA256: expectedExec,
					snapshot:        afterSnap,
				})
			}
		}
		_ = rootAfter.Close()
	}
	return nil
}

func verifyLlamaRegistryEntryForCurrentHost(entry *RegistryEntry, preferredAssetName string) error {
	return verifyLlamaRegistryEntryWithCache(nil, entry, preferredAssetName)
}

func verifyLlamaRegistryEntryWithCache(cache *llamaLoaderBundleCache, entry *RegistryEntry, preferredAssetName string) error {
	if entry == nil || entry.Engine != EngineLlama || strings.TrimSpace(entry.Version) == "" {
		return errors.New("llama registry owner identity is incomplete")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.Platform), currentGOOS()+"/"+currentGOARCH()) {
		return errors.New("llama registry platform does not match the current host")
	}
	if strings.TrimSpace(entry.AssetName) == "" || strings.TrimSpace(entry.AssetName) != strings.TrimSpace(preferredAssetName) {
		return errors.New("llama registry release asset does not match the current host")
	}
	if strings.TrimSpace(entry.AcceleratorPlane) != llamaAcceleratorPlaneForAsset(entry.AssetName) {
		return errors.New("llama registry accelerator identity is incomplete")
	}
	digest := strings.ToLower(strings.TrimSpace(entry.SHA256))
	decoded, err := hex.DecodeString(digest)
	if err != nil || len(decoded) != 32 {
		return errors.New("llama registry binary SHA-256 evidence is incomplete")
	}
	expectedExec := strings.ToLower(strings.TrimSpace(entry.ExecutionSHA256))
	asset, assetErr := llamaReleaseAssetByName(entry.Version, entry.AssetName)
	if expectedExec != "" {
		execDecoded, execErr := hex.DecodeString(expectedExec)
		if execErr != nil || len(execDecoded) != 32 {
			return errors.New("llama registry loader bundle SHA-256 evidence is incomplete")
		}
		if assetErr == nil && strings.EqualFold(digest, asset.BinarySHA256) && asset.ExecutionSHA256 != "" && !strings.EqualFold(expectedExec, asset.ExecutionSHA256) {
			return fmt.Errorf("%w: llama loader bundle SHA-256 does not match the approved release", ErrEngineBinaryHashMismatch)
		}
	} else if assetErr == nil && strings.EqualFold(digest, asset.BinarySHA256) && asset.ExecutionSHA256 != "" {
		expectedExec = strings.ToLower(strings.TrimSpace(asset.ExecutionSHA256))
	}
	if expectedExec != "" {
		return verifyLlamaLoaderBundleWithCache(cache, entry.BinaryPath, digest, expectedExec)
	}
	info, err := os.Lstat(strings.TrimSpace(entry.BinaryPath))
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("llama registry binary is unavailable")
	}
	actual, err := sha256File(entry.BinaryPath)
	if err != nil || !strings.EqualFold(actual, digest) {
		return errors.New("llama registry binary SHA-256 evidence does not match")
	}
	return nil
}

func registryKey(engine EngineKind, version string) string {
	return string(engine) + "/" + version
}
