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
	BinarySHA256           string                        `json:"binary_sha256,omitempty"`
	AudioCppFileSHA256     map[string]string             `json:"audio_cpp_file_sha256,omitempty"`
	AudioCppFileIdentities map[string]SherpaFileIdentity `json:"audio_cpp_file_identities,omitempty"`
	PackageFileSHA256      map[string]string             `json:"package_file_sha256,omitempty"`
	PackageFileIdentities  map[string]SherpaFileIdentity `json:"package_file_identities,omitempty"`
	SherpaFileSHA256       map[string]string             `json:"sherpa_file_sha256,omitempty"`
	SherpaFileIdentities   map[string]SherpaFileIdentity `json:"sherpa_file_identities,omitempty"`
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
	diskStamp       registryFileStamp
	entries         map[string]*RegistryEntry // key: "engine/version"
	conflictEntries map[string][]*RegistryEntry
	loadConflict    string
}

type registryFileStamp struct {
	known           bool
	exists          bool
	volume          uint64
	index           uint64
	size            int64
	modTimeUnixNano int64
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

type registryDiskState struct {
	entries         map[string]*RegistryEntry
	conflictEntries map[string][]*RegistryEntry
	loadConflict    string
}

func statRegistryFile(path string) registryFileStamp {
	clean := filepath.Clean(strings.TrimSpace(path))
	if clean == "" {
		return registryFileStamp{}
	}
	info, err := os.Stat(clean)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return registryFileStamp{known: true, exists: false}
		}
		return registryFileStamp{}
	}
	stamp := registryFileStamp{
		known:           true,
		exists:          true,
		size:            info.Size(),
		modTimeUnixNano: info.ModTime().UnixNano(),
	}
	if info.Mode().IsRegular() && filepath.IsAbs(clean) {
		if id, idErr := engineFileIdentityOf(clean); idErr == nil {
			stamp.volume = id.volume
			stamp.index = id.index
			stamp.size = id.size
			stamp.modTimeUnixNano = id.modTimeUnixNano
		}
	}
	return stamp
}

func loadRegistryState(root, path string) (registryDiskState, error) {
	state := registryDiskState{
		entries:         make(map[string]*RegistryEntry),
		conflictEntries: make(map[string][]*RegistryEntry),
	}

	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return state, nil
		}
		return state, fmt.Errorf("read engine registry: %w", err)
	}

	if len(data) == 0 {
		return state, nil
	}

	var entries []*RegistryEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		state.loadConflict = "ENGINE_REGISTRY_DOCUMENT_INVALID"
		return state, nil
	}
	grouped := make(map[string][]*RegistryEntry)
	for _, e := range entries {
		if e == nil {
			state.loadConflict = "ENGINE_REGISTRY_ENTRY_INVALID"
			continue
		}
		key := registryKey(e.Engine, e.Version)
		grouped[key] = append(grouped[key], cloneRegistryEntry(e))
	}
	for key, candidates := range grouped {
		if len(candidates) != 1 {
			state.conflictEntries[key] = candidates
			continue
		}
		e := cloneRegistryEntry(candidates[0])
		resolved, resolveErr := resolveRegistryBinaryPath(root, e)
		if resolveErr != nil {
			state.conflictEntries[key] = candidates
			continue
		}
		e.BinaryPath = resolved
		state.entries[key] = e
	}
	return state, nil
}

func (r *Registry) applyDiskStateLocked(state registryDiskState, stamp registryFileStamp) {
	r.entries = state.entries
	r.conflictEntries = state.conflictEntries
	r.loadConflict = state.loadConflict
	r.diskStamp = stamp
}

func openRegistry(dir, path string) (*Registry, error) {
	cleanRoot := filepath.Clean(dir)
	unlock, err := acquireRegistrySharedFileLock(path)
	if err != nil {
		return nil, err
	}
	defer unlock()

	stamp := statRegistryFile(path)
	state, err := loadRegistryState(cleanRoot, path)
	if err != nil {
		return nil, err
	}
	return &Registry{
		path:            path,
		root:            cleanRoot,
		diskStamp:       stamp,
		entries:         state.entries,
		conflictEntries: state.conflictEntries,
		loadConflict:    state.loadConflict,
	}, nil
}

// refreshIfChanged reloads registry.json under the shared cross-slot file lock
// whenever another slot or process has created, removed, or replaced it on disk.
func (r *Registry) refreshIfChanged() {
	if r == nil {
		return
	}
	r.mu.RLock()
	path := r.path
	currentStamp := r.diskStamp
	r.mu.RUnlock()
	if strings.TrimSpace(path) == "" {
		return
	}
	observed := statRegistryFile(path)
	if observed.known && currentStamp.known && observed == currentStamp {
		return
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if strings.TrimSpace(r.path) == "" {
		return
	}
	observed = statRegistryFile(r.path)
	if observed.known && r.diskStamp.known && observed == r.diskStamp {
		return
	}
	unlock, err := acquireRegistrySharedFileLock(r.path)
	if err != nil {
		return
	}
	defer unlock()

	stamp := statRegistryFile(r.path)
	state, err := loadRegistryState(r.root, r.path)
	if err != nil {
		return
	}
	r.applyDiskStateLocked(state, stamp)
}

func (r *Registry) Conflicts() []RegistryConflict {
	if r == nil {
		return nil
	}
	r.refreshIfChanged()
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

// Get returns the registry entry for the given engine and version, or nil.
func (r *Registry) Get(engine EngineKind, version string) *RegistryEntry {
	if r == nil {
		return nil
	}
	r.refreshIfChanged()
	r.mu.RLock()
	defer r.mu.RUnlock()
	key := registryKey(engine, version)
	return cloneRegistryEntry(r.entries[key])
}

// ConflictReason reports an owner-scoped registry conflict without collapsing
// it into a missing entry. Materializers use this before any download or
// promotion so ambiguous inventory remains inert until Check & Sync reports it.
func (r *Registry) ConflictReason(engine EngineKind, version string) string {
	if r == nil {
		return "ENGINE_REGISTRY_UNAVAILABLE"
	}
	r.refreshIfChanged()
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

	cloned := cloneRegistryEntry(entry)
	if cloned == nil {
		return errors.New("engine registry entry is required")
	}
	if strings.TrimSpace(cloned.BinaryPath) != "" {
		resolved, err := resolveRegistryBinaryPath(r.root, cloned)
		if err != nil || !filepath.IsAbs(resolved) {
			return fmt.Errorf("engine registry binary must match its owner identity and fixed environments layout")
		}
		cloned.BinaryPath = resolved
	}

	unlock, err := acquireRegistryFileLock(r.path)
	if err != nil {
		return err
	}
	defer unlock()

	state, err := loadRegistryState(r.root, r.path)
	if err != nil {
		return err
	}
	if state.loadConflict != "" {
		r.applyDiskStateLocked(state, statRegistryFile(r.path))
		return errors.New("engine registry document requires owner reconciliation")
	}
	key := registryKey(cloned.Engine, cloned.Version)
	if _, conflict := state.conflictEntries[key]; conflict {
		r.applyDiskStateLocked(state, statRegistryFile(r.path))
		return errors.New("engine registry identity requires owner reconciliation")
	}
	state.entries[key] = cloned
	if err := persistRegistryState(r.root, r.path, state); err != nil {
		return err
	}
	r.applyDiskStateLocked(state, statRegistryFile(r.path))
	return nil
}

// Remove deletes a registry entry and persists to disk.
func (r *Registry) Remove(engine EngineKind, version string) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	unlock, err := acquireRegistryFileLock(r.path)
	if err != nil {
		return err
	}
	defer unlock()

	state, err := loadRegistryState(r.root, r.path)
	if err != nil {
		return err
	}
	if state.loadConflict != "" {
		r.applyDiskStateLocked(state, statRegistryFile(r.path))
		return errors.New("engine registry document requires owner reconciliation")
	}
	key := registryKey(engine, version)
	if _, conflict := state.conflictEntries[key]; conflict {
		r.applyDiskStateLocked(state, statRegistryFile(r.path))
		return errors.New("engine registry identity requires owner reconciliation")
	}
	delete(state.entries, key)
	if err := persistRegistryState(r.root, r.path, state); err != nil {
		return err
	}
	r.applyDiskStateLocked(state, statRegistryFile(r.path))
	return nil
}

// List returns all registry entries.
func (r *Registry) List() []*RegistryEntry {
	if r == nil {
		return nil
	}
	r.refreshIfChanged()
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
	if entry.AudioCppFileIdentities != nil {
		cloned.AudioCppFileIdentities = make(map[string]SherpaFileIdentity, len(entry.AudioCppFileIdentities))
		for name, identity := range entry.AudioCppFileIdentities {
			cloned.AudioCppFileIdentities[name] = identity
		}
	}
	if entry.PackageFileSHA256 != nil {
		cloned.PackageFileSHA256 = make(map[string]string, len(entry.PackageFileSHA256))
		for name, digest := range entry.PackageFileSHA256 {
			cloned.PackageFileSHA256[name] = digest
		}
	}
	if entry.PackageFileIdentities != nil {
		cloned.PackageFileIdentities = make(map[string]SherpaFileIdentity, len(entry.PackageFileIdentities))
		for name, identity := range entry.PackageFileIdentities {
			cloned.PackageFileIdentities[name] = identity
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

func persistRegistryState(root, path string, state registryDiskState) error {
	if state.loadConflict != "" {
		return errors.New("engine registry document requires owner reconciliation")
	}
	keys := make([]string, 0, len(state.entries))
	for key := range state.entries {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	entries := make([]*RegistryEntry, 0, len(state.entries))
	for _, key := range keys {
		e := state.entries[key]
		cloned := cloneRegistryEntry(e)
		if strings.TrimSpace(cloned.BinaryPath) != "" {
			relative, err := filepath.Rel(root, cloned.BinaryPath)
			if err != nil || filepath.IsAbs(relative) || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
				return fmt.Errorf("engine registry binary escaped environments root")
			}
			cloned.BinaryPath = filepath.ToSlash(relative)
		}
		entries = append(entries, cloned)
	}
	conflictKeys := make([]string, 0, len(state.conflictEntries))
	for key := range state.conflictEntries {
		conflictKeys = append(conflictKeys, key)
	}
	sort.Strings(conflictKeys)
	for _, key := range conflictKeys {
		for _, entry := range state.conflictEntries[key] {
			entries = append(entries, cloneRegistryEntry(entry))
		}
	}

	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal engine registry: %w", err)
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create engine registry directory: %w", err)
	}
	if err := ensureSharedOwnedDirMode(dir); err != nil {
		return fmt.Errorf("prepare engine registry directory: %w", err)
	}

	tmpFile, err := os.CreateTemp(dir, ".registry-*.tmp")
	if err != nil {
		return fmt.Errorf("create engine registry temp: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("write engine registry temp: %w", err)
	}
	if err := tmpFile.Chmod(0o644); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("prepare shared engine registry: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("sync engine registry temp: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return fmt.Errorf("close engine registry temp: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return fmt.Errorf("rename engine registry: %w", err)
	}
	cleanupTmp = false
	return nil
}

func resolveRegistryBinaryPath(root string, entry *RegistryEntry) (string, error) {
	root = filepath.Clean(strings.TrimSpace(root))
	if entry == nil {
		return "", errors.New("engine registry entry is required")
	}
	expected, known, err := registryBinaryPathForOwnerIdentity(root, entry.Engine, entry.Version)
	if err != nil {
		return "", err
	}
	value := strings.TrimSpace(entry.BinaryPath)
	if !known {
		if value == "" {
			return "", nil
		}
		return "", errors.New("engine registry binary locator is invalid")
	}
	if value == "" {
		return expected, nil
	}
	if !filepath.IsAbs(value) {
		cleaned := filepath.Clean(filepath.FromSlash(value))
		if cleaned == "." || cleaned == ".." || filepath.IsAbs(cleaned) || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
			return "", errors.New("engine registry binary locator is invalid")
		}
		resolved := filepath.Join(root, cleaned)
		if !sameManagedPath(resolved, expected) {
			return "", errors.New("engine registry binary locator does not match owner identity")
		}
		return expected, nil
	}
	if !sameManagedPath(filepath.Clean(value), expected) {
		return "", errors.New("engine registry binary locator does not match owner identity")
	}
	return expected, nil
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
	return verifyLlamaLoaderBundleWithMode(cache, binaryPath, expectedBinarySHA256, expectedExecutionSHA256, false)
}

func verifyLlamaLoaderBundleWithMode(cache *llamaLoaderBundleCache, binaryPath string, expectedBinarySHA256 string, expectedExecutionSHA256 string, forceFullHash bool) error {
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
	if !forceFullHash {
		if proof, ok := cache.get(dir); ok && proof.snapshot == beforeSnap && proof.binarySHA256 == expectedBin && proof.executionSHA256 == expectedExec {
			return nil
		}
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
	return verifyLlamaRegistryEntryWithMode(nil, entry, preferredAssetName, true)
}

func verifyLlamaRegistryEntryWithCache(cache *llamaLoaderBundleCache, entry *RegistryEntry, preferredAssetName string) error {
	return verifyLlamaRegistryEntryWithMode(cache, entry, preferredAssetName, false)
}

func verifyLlamaRegistryEntryStrict(cache *llamaLoaderBundleCache, entry *RegistryEntry, preferredAssetName string) error {
	return verifyLlamaRegistryEntryWithMode(cache, entry, preferredAssetName, true)
}

func verifyLlamaRegistryEntryWithMode(cache *llamaLoaderBundleCache, entry *RegistryEntry, preferredAssetName string, forceFullHash bool) error {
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
		return verifyLlamaLoaderBundleWithMode(cache, entry.BinaryPath, digest, expectedExec, forceFullHash)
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
