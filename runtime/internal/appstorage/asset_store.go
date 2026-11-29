package appstorage

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"mime"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	AssetDefaultPageSize        = 100
	AssetMaxPageSize            = 500
	AssetChunkBytes             = 1024 * 1024
	AssetDefaultMaxObjectBytes  = int64(8 * 1024 * 1024 * 1024)
	AssetDefaultMaxOwnerBytes   = int64(64 * 1024 * 1024 * 1024)
	AssetDefaultMaxOwnerObjects = int64(100000)
	AssetDefaultMinFreeBytes    = int64(1024 * 1024 * 1024)
	AssetDefaultActiveStreams   = 16

	assetMetadataStream   = ":nimi.asset"
	assetMetadataSuffix   = ".nimi-meta"
	assetMaxMetadataBytes = 16 * 1024
)

var (
	ErrAssetNotFound        = errors.New("managed App asset not found")
	ErrAssetContentConflict = errors.New("managed App asset content changed")
	ErrAssetAlreadyExists   = errors.New("managed App asset already exists")
	ErrAssetQuota           = errors.New("managed App asset quota exceeded")
	ErrAssetTooLarge        = errors.New("managed App asset is too large")
	ErrAssetUnavailable     = errors.New("managed App asset storage is unavailable")
	ErrAssetCorrupt         = errors.New("managed App asset is corrupt")
	ErrAssetCursorInvalid   = errors.New("managed App asset cursor is invalid")
	ErrAssetMediaInvalid    = errors.New("managed App asset media type is invalid")
)

type AssetPolicy struct {
	MaxObjectBytes  int64
	MaxOwnerBytes   int64
	MaxOwnerObjects int64
	MinFreeBytes    int64
	ActiveStreams   int
}

func (policy AssetPolicy) normalized() AssetPolicy {
	if policy.MaxObjectBytes <= 0 {
		policy.MaxObjectBytes = AssetDefaultMaxObjectBytes
	}
	if policy.MaxOwnerBytes <= 0 {
		policy.MaxOwnerBytes = AssetDefaultMaxOwnerBytes
	}
	if policy.MaxOwnerObjects <= 0 {
		policy.MaxOwnerObjects = AssetDefaultMaxOwnerObjects
	}
	if policy.MinFreeBytes <= 0 {
		policy.MinFreeBytes = AssetDefaultMinFreeBytes
	}
	if policy.ActiveStreams <= 0 {
		policy.ActiveStreams = AssetDefaultActiveStreams
	}
	return policy
}

type AssetRecord struct {
	RelativePath string
	MediaType    string
	SizeBytes    int64
	SHA256       string
	CreatedAt    time.Time
	ModifiedAt   time.Time
}

type AssetListPage struct {
	Assets     []AssetRecord
	NextCursor string
}

type AssetSource struct {
	Record AssetRecord
	Body   io.ReadSeekCloser
}

// VerifiedAssetInput is a Runtime-custody source whose public target metadata
// must match the bytes observed during the copy before commit.
type VerifiedAssetInput struct {
	MediaType string
	SizeBytes int64
	SHA256    string
	Body      io.ReadCloser
}

// AssetCommitGuard belongs to the calling Runtime resource owner. It must
// invoke commit synchronously while holding its permission/cancellation fence.
// Candidate preparation and quota reconciliation have already finished.
type AssetCommitGuard func(prepared AssetRecord, commit func() error) error

type assetDiskMetadata struct {
	MediaType  string    `json:"media_type,omitempty"`
	SizeBytes  int64     `json:"size_bytes"`
	SHA256     string    `json:"sha256"`
	CreatedAt  time.Time `json:"created_at"`
	ModifiedAt time.Time `json:"modified_at"`
}

type assetOwnerState struct {
	quotaMu         sync.Mutex
	indexReady      bool
	records         []AssetRecord // sorted by the public path under quotaMu
	usedBytes       int64
	streams         chan struct{}
	candidatesMu    sync.Mutex
	candidatesReady bool
}

// @nimi-authority: definition.nimi.runtime.app-surface.app-projection-plane
type AssetStore struct {
	revealViews AssetRevealViews
	dataRoot    string
	policy      AssetPolicy
	cursorKey   [32]byte

	mu        sync.Mutex
	owners    map[string]*assetOwnerState
	pathLocks map[string]*sync.Mutex
}

func NewAssetStore(dataRootRef string, policy AssetPolicy) (*AssetStore, error) {
	dataRootRef = filepath.Clean(strings.TrimSpace(dataRootRef))
	if dataRootRef == "." || dataRootRef == "" || !filepath.IsAbs(dataRootRef) {
		return nil, ErrAssetUnavailable
	}
	baseRoot := filepath.Join(dataRootRef, managedStorageDirectory, "v1")
	if err := materializeRoot(dataRootRef, baseRoot); err != nil {
		return nil, ErrAssetUnavailable
	}
	store := &AssetStore{
		dataRoot: dataRootRef, policy: policy.normalized(),
		owners: make(map[string]*assetOwnerState), pathLocks: make(map[string]*sync.Mutex),
	}
	if _, err := rand.Read(store.cursorKey[:]); err != nil {
		return nil, ErrAssetUnavailable
	}
	return store, nil
}

func (store *AssetStore) Write(
	ctx context.Context,
	owner ManagedOwner,
	relativePath string,
	mediaType string,
	overwrite bool,
	source io.ReadCloser,
) (AssetRecord, error) {
	return store.write(ctx, owner, relativePath, mediaType, overwrite, source, nil, nil, "")
}

func (store *AssetStore) Adopt(
	ctx context.Context,
	owner ManagedOwner,
	relativePath string,
	overwrite bool,
	input VerifiedAssetInput,
) (AssetRecord, error) {
	verification := &assetVerification{SizeBytes: input.SizeBytes, SHA256: strings.ToLower(strings.TrimSpace(input.SHA256))}
	return store.write(ctx, owner, relativePath, input.MediaType, overwrite, input.Body, verification, nil, "")
}

func (store *AssetStore) WriteGuarded(ctx context.Context, owner ManagedOwner, relativePath, mediaType string, overwrite bool, source io.ReadCloser, guard AssetCommitGuard, expectedSHA256 string) (AssetRecord, error) {
	if guard == nil {
		if source != nil {
			_ = source.Close()
		}
		return AssetRecord{}, ErrAssetUnavailable
	}
	return store.write(ctx, owner, relativePath, mediaType, overwrite, source, nil, guard, expectedSHA256)
}

// @nimi-authority: rule.nimi.runtime.app-surface.integration-asset-commit
func (store *AssetStore) AdoptGuarded(ctx context.Context, owner ManagedOwner, relativePath string, overwrite bool, input VerifiedAssetInput, guard AssetCommitGuard) (AssetRecord, error) {
	if guard == nil {
		if input.Body != nil {
			_ = input.Body.Close()
		}
		return AssetRecord{}, ErrAssetUnavailable
	}
	verification := &assetVerification{SizeBytes: input.SizeBytes, SHA256: strings.ToLower(strings.TrimSpace(input.SHA256))}
	return store.write(ctx, owner, relativePath, input.MediaType, overwrite, input.Body, verification, guard, "")
}

type assetVerification struct {
	SizeBytes int64
	SHA256    string
}

func (store *AssetStore) write(
	ctx context.Context,
	owner ManagedOwner,
	relativePath string,
	mediaType string,
	overwrite bool,
	source io.ReadCloser,
	verification *assetVerification,
	guard AssetCommitGuard,
	expectedSHA256 string,
) (AssetRecord, error) {
	if ctx == nil || source == nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	defer func() { _ = source.Close() }()
	normalizedPath, err := NormalizeAssetRelativePath(relativePath)
	if err != nil {
		return AssetRecord{}, err
	}
	normalizedMedia, err := normalizeAssetMediaType(mediaType)
	if err != nil {
		return AssetRecord{}, err
	}
	if verification != nil && verification.SizeBytes > store.policy.MaxObjectBytes {
		return AssetRecord{}, ErrAssetTooLarge
	}
	if verification != nil && (verification.SizeBytes < 0 ||
		len(verification.SHA256) != len("sha256:")+sha256.Size*2 || !strings.HasPrefix(verification.SHA256, "sha256:") ||
		verification.SHA256 != strings.ToLower(verification.SHA256)) {
		return AssetRecord{}, ErrAssetCorrupt
	}
	if verification != nil {
		if _, err := hex.DecodeString(strings.TrimPrefix(verification.SHA256, "sha256:")); err != nil {
			return AssetRecord{}, ErrAssetCorrupt
		}
	}
	ownerRoot, normalizedOwner, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return AssetRecord{}, err
	}
	state, ownerKey := store.ownerState(normalizedOwner)
	if err := acquireAssetStream(ctx, state); err != nil {
		return AssetRecord{}, err
	}
	defer releaseAssetStream(state)
	unlock := store.lockAssetPaths(ownerKey, normalizedPath)
	defer unlock()

	objectsRoot, candidatesRoot, err := store.materializeAssetRoots(ownerRoot)
	if err != nil {
		return AssetRecord{}, err
	}
	if err := state.prepareCandidates(candidatesRoot); err != nil {
		return AssetRecord{}, err
	}
	target, err := assetObjectPath(objectsRoot, normalizedPath)
	if err != nil {
		return AssetRecord{}, err
	}
	existing, existingErr := store.readRecord(ctx, objectsRoot, normalizedPath)
	if existingErr == nil && !overwrite {
		return AssetRecord{}, ErrAssetAlreadyExists
	}
	if existingErr != nil && !errors.Is(existingErr, ErrAssetNotFound) {
		return AssetRecord{}, existingErr
	}

	// @nimi-authority: rule.nimi.runtime.app-surface.r043
	if expectedSHA256 != "" && (existingErr != nil || existing.SHA256 != expectedSHA256) {
		return AssetRecord{}, ErrAssetContentConflict
	}

	candidate, err := os.CreateTemp(candidatesRoot, ".asset-candidate-*")
	if err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	candidatePath := candidate.Name()
	committed := false
	defer func() {
		_ = candidate.Close()
		if !committed {
			_ = os.Remove(candidatePath)
			_ = removeAssetMetadata(candidatePath)
		}
	}()
	if err := candidate.Chmod(0o600); err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	hasher := sha256.New()
	sizeBytes, err := copyAssetBody(ctx, candidate, hasher, source, store.policy.MaxObjectBytes)
	if err != nil {
		return AssetRecord{}, err
	}
	observedDigest := "sha256:" + hex.EncodeToString(hasher.Sum(nil))
	if verification != nil && (sizeBytes != verification.SizeBytes || observedDigest != verification.SHA256) {
		return AssetRecord{}, ErrAssetCorrupt
	}
	now := time.Now().UTC()
	createdAt := now
	if existingErr == nil {
		createdAt = existing.CreatedAt
	}
	metadata := assetDiskMetadata{
		MediaType: normalizedMedia, SizeBytes: sizeBytes,
		SHA256: observedDigest, CreatedAt: createdAt, ModifiedAt: now,
	}
	if err := candidate.Sync(); err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	if err := candidate.Close(); err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	if err := writeAssetMetadata(candidatePath, metadata); err != nil {
		return AssetRecord{}, err
	}

	state.quotaMu.Lock()
	defer state.quotaMu.Unlock()
	if err := store.ensureAssetIndex(ctx, state, objectsRoot); err != nil {
		return AssetRecord{}, err
	}
	usageBytes, usageObjects := state.usedBytes, int64(len(state.records))
	existingBytes := int64(0)
	if existingErr == nil {
		existingBytes = existing.SizeBytes
	}
	newObjects := usageObjects
	if existingErr != nil {
		newObjects++
	}
	if usageBytes-existingBytes+sizeBytes > store.policy.MaxOwnerBytes || newObjects > store.policy.MaxOwnerObjects {
		return AssetRecord{}, ErrAssetQuota
	}
	availableBytes, freeErr := AvailableDiskBytes(store.dataRoot)
	if freeErr != nil || availableBytes < store.policy.MinFreeBytes {
		return AssetRecord{}, ErrAssetUnavailable
	}
	if _, err := ensureManagedParent(objectsRoot, target, true); err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	publish := func() (AssetRecord, error) {
		if err := ctx.Err(); err != nil {
			return AssetRecord{}, err
		}
		if committed {
			return AssetRecord{}, ErrAssetUnavailable
		}
		if err := store.invalidateReveal(target); err != nil {
			return AssetRecord{}, err
		}
		if err := commitAssetCandidate(candidatePath, target); err != nil {
			state.indexReady = false
			return AssetRecord{}, fmt.Errorf("%w: commit asset payload: %v", ErrAssetUnavailable, err)
		}
		committed = true
		record := metadata.public(normalizedPath)
		state.updateAsset(normalizedPath, &record)
		return record, nil
	}
	if guard == nil {
		return publish()
	}
	var result AssetRecord
	err = guard(metadata.public(normalizedPath), func() error {
		var publishErr error
		result, publishErr = publish()
		return publishErr
	})
	if err == nil && !committed {
		return AssetRecord{}, ErrAssetUnavailable
	}
	if err != nil && committed {
		state.indexReady = false
	}
	return result, err
}

func (store *AssetStore) Stat(ctx context.Context, owner ManagedOwner, relativePath string) (AssetRecord, error) {
	normalizedPath, err := NormalizeAssetRelativePath(relativePath)
	if err != nil {
		return AssetRecord{}, err
	}
	ownerRoot, _, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return AssetRecord{}, err
	}
	objectsRoot := filepath.Join(ownerRoot, "assets", "objects")
	return store.readRecord(ctx, objectsRoot, normalizedPath)
}

func (store *AssetStore) Open(ctx context.Context, owner ManagedOwner, relativePath string) (*AssetSource, error) {
	record, body, err := store.openAsset(ctx, owner, relativePath)
	if err != nil {
		return nil, err
	}
	return &AssetSource{Record: record, Body: body}, nil
}

func (store *AssetStore) openAsset(ctx context.Context, owner ManagedOwner, relativePath string) (AssetRecord, *assetFileBody, error) {
	normalizedPath, err := NormalizeAssetRelativePath(relativePath)
	if err != nil {
		return AssetRecord{}, nil, err
	}
	ownerRoot, normalizedOwner, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return AssetRecord{}, nil, err
	}
	state, _ := store.ownerState(normalizedOwner)
	if err := acquireAssetStream(ctx, state); err != nil {
		return AssetRecord{}, nil, err
	}
	objectsRoot := filepath.Join(ownerRoot, "assets", "objects")
	target, err := assetObjectPath(objectsRoot, normalizedPath)
	if err != nil {
		releaseAssetStream(state)
		return AssetRecord{}, nil, err
	}
	file, metadata, err := openAndVerifyAsset(ctx, target)
	if err != nil {
		releaseAssetStream(state)
		return AssetRecord{}, nil, err
	}
	body := &assetFileBody{
		reader: io.NewSectionReader(file, 0, metadata.SizeBytes), file: file, ctx: ctx,
		release: func() { releaseAssetStream(state) },
	}
	return metadata.public(normalizedPath), body, nil
}

// ResolveRevealTarget fully verifies one owner-bound committed asset and
// returns its host-private physical payload path. Callers must never project
// the absolute path outside the native protected Host operation.
func (store *AssetStore) ResolveRevealTarget(ctx context.Context, owner ManagedOwner, relativePath string) (AssetRecord, string, error) {
	source, err := store.Open(ctx, owner, relativePath)
	if err != nil {
		return AssetRecord{}, "", err
	}
	record := source.Record
	if err := source.Body.Close(); err != nil {
		return AssetRecord{}, "", ErrAssetUnavailable
	}
	ownerRoot, _, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return AssetRecord{}, "", err
	}
	target, err := assetObjectPath(filepath.Join(ownerRoot, "assets", "objects"), record.RelativePath)
	if err != nil || !filepath.IsAbs(target) {
		return AssetRecord{}, "", ErrAssetUnavailable
	}
	return record, target, nil
}

func (store *AssetStore) List(ctx context.Context, owner ManagedOwner, prefix string, cursor string, pageSize int) (AssetListPage, error) {
	normalizedPrefix, err := NormalizeAssetListPrefix(prefix)
	if err != nil {
		return AssetListPage{}, err
	}
	if pageSize == 0 {
		pageSize = AssetDefaultPageSize
	}
	if pageSize < 1 || pageSize > AssetMaxPageSize {
		return AssetListPage{}, ErrAssetCursorInvalid
	}
	ownerRoot, normalizedOwner, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return AssetListPage{}, err
	}
	state, ownerKey := store.ownerState(normalizedOwner)
	after := ""
	if cursor != "" {
		payload, err := store.parseCursor(cursor)
		if err != nil || payload.OwnerKey != ownerKey || payload.Prefix != normalizedPrefix {
			return AssetListPage{}, ErrAssetCursorInvalid
		}
		after = payload.After
	}
	objectsRoot := filepath.Join(ownerRoot, "assets", "objects")
	state.quotaMu.Lock()
	defer state.quotaMu.Unlock()
	if err := store.ensureAssetIndex(ctx, state, objectsRoot); err != nil {
		return AssetListPage{}, err
	}
	start := sort.Search(len(state.records), func(i int) bool {
		key := state.records[i].RelativePath
		return key >= normalizedPrefix && key > after
	})
	matches := func(key string) bool {
		return normalizedPrefix == "" || key == normalizedPrefix ||
			strings.HasSuffix(normalizedPrefix, "/") && strings.HasPrefix(key, normalizedPrefix)
	}
	page := AssetListPage{}
	for start < len(state.records) && len(page.Assets) < pageSize && matches(state.records[start].RelativePath) {
		record, err := store.readRecord(ctx, objectsRoot, state.records[start].RelativePath)
		if err != nil {
			state.indexReady = false
			return AssetListPage{}, err
		}
		page.Assets = append(page.Assets, record)
		start++
	}
	if start < len(state.records) && matches(state.records[start].RelativePath) && len(page.Assets) > 0 {
		page.NextCursor, err = store.issueCursor(assetCursorPayload{OwnerKey: ownerKey, Prefix: normalizedPrefix, After: page.Assets[len(page.Assets)-1].RelativePath})
		if err != nil {
			return AssetListPage{}, err
		}
	}
	return page, nil
}

func (store *AssetStore) Remove(ctx context.Context, owner ManagedOwner, relativePath string) (bool, error) {
	return store.RemoveGuarded(ctx, owner, relativePath, commitStorageMutation)
}

func commitStorageMutation(commit func() error) error { return commit() }

func (store *AssetStore) RemoveGuarded(ctx context.Context, owner ManagedOwner, relativePath string, guard CommitGuard) (bool, error) {
	if guard == nil {
		return false, ErrAssetUnavailable
	}
	normalizedPath, err := NormalizeAssetRelativePath(relativePath)
	if err != nil {
		return false, err
	}
	ownerRoot, normalizedOwner, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return false, err
	}
	state, ownerKey := store.ownerState(normalizedOwner)
	unlock := store.lockAssetPaths(ownerKey, normalizedPath)
	defer unlock()
	state.quotaMu.Lock()
	defer state.quotaMu.Unlock()
	objectsRoot := filepath.Join(ownerRoot, "assets", "objects")
	target, err := assetObjectPath(objectsRoot, normalizedPath)
	if err != nil {
		return false, err
	}
	if _, err := store.readRecord(ctx, objectsRoot, normalizedPath); errors.Is(err, ErrAssetNotFound) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	if err := store.ensureAssetIndex(ctx, state, objectsRoot); err != nil {
		return false, err
	}
	err = guard(func() error {
		if err := store.invalidateReveal(target); err != nil {
			return err
		}
		if err := removeAssetPayload(target); err != nil {
			state.indexReady = false
			return ErrAssetUnavailable
		}
		state.updateAsset(normalizedPath, nil)
		removeEmptyAssetParents(objectsRoot, filepath.Dir(target))
		return nil
	})
	return err == nil, err
}

func (store *AssetStore) Move(ctx context.Context, owner ManagedOwner, from string, to string, overwrite bool) (AssetRecord, error) {
	return store.MoveGuarded(ctx, owner, from, to, overwrite, commitStorageMutation)
}

func (store *AssetStore) MoveGuarded(ctx context.Context, owner ManagedOwner, from string, to string, overwrite bool, guard CommitGuard) (AssetRecord, error) {
	if guard == nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	fromPath, err := NormalizeAssetRelativePath(from)
	if err != nil {
		return AssetRecord{}, err
	}
	toPath, err := NormalizeAssetRelativePath(to)
	if err != nil || fromPath == toPath {
		return AssetRecord{}, ErrAssetPathInvalid
	}
	ownerRoot, normalizedOwner, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return AssetRecord{}, err
	}
	state, ownerKey := store.ownerState(normalizedOwner)
	unlock := store.lockAssetPaths(ownerKey, fromPath, toPath)
	defer unlock()
	state.quotaMu.Lock()
	defer state.quotaMu.Unlock()
	objectsRoot := filepath.Join(ownerRoot, "assets", "objects")
	fromTarget, _ := assetObjectPath(objectsRoot, fromPath)
	toTarget, _ := assetObjectPath(objectsRoot, toPath)
	record, err := store.readRecord(ctx, objectsRoot, fromPath)
	if err != nil {
		return AssetRecord{}, err
	}
	if _, targetErr := store.readRecord(ctx, objectsRoot, toPath); targetErr == nil && !overwrite {
		return AssetRecord{}, ErrAssetAlreadyExists
	} else if targetErr != nil && !errors.Is(targetErr, ErrAssetNotFound) {
		return AssetRecord{}, targetErr
	}
	if _, err := ensureManagedParent(objectsRoot, toTarget, true); err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	if err := store.ensureAssetIndex(ctx, state, objectsRoot); err != nil {
		return AssetRecord{}, err
	}
	err = guard(func() error {
		if err := store.invalidateReveal(fromTarget, toTarget); err != nil {
			return err
		}
		if err := moveAssetPayload(fromTarget, toTarget); err != nil {
			state.indexReady = false
			return ErrAssetUnavailable
		}
		removeEmptyAssetParents(objectsRoot, filepath.Dir(fromTarget))
		record.RelativePath = toPath
		state.updateAsset(fromPath, nil)
		state.updateAsset(toPath, &record)
		return nil
	})
	if err != nil {
		return AssetRecord{}, err
	}
	return record, nil
}

func (store *AssetStore) Usage(ctx context.Context, owner ManagedOwner) (int64, int64, error) {
	ownerRoot, normalizedOwner, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return 0, 0, err
	}
	state, _ := store.ownerState(normalizedOwner)
	state.quotaMu.Lock()
	defer state.quotaMu.Unlock()
	if err := store.ensureAssetIndex(ctx, state, filepath.Join(ownerRoot, "assets", "objects")); err != nil {
		return 0, 0, err
	}
	if state.usedBytes > store.policy.MaxOwnerBytes {
		return 0, 0, ErrAssetQuota
	}
	return state.usedBytes, int64(len(state.records)), nil
}

func (store *AssetStore) ownerState(owner ManagedOwner) (*assetOwnerState, string) {
	key := managedOwnerKey(owner)
	store.mu.Lock()
	defer store.mu.Unlock()
	state := store.owners[key]
	if state == nil {
		state = &assetOwnerState{streams: make(chan struct{}, store.policy.ActiveStreams)}
		store.owners[key] = state
	}
	return state, key
}

func managedOwnerKey(owner ManagedOwner) string {
	digest := sha256.Sum256([]byte(owner.AccountID + "\x00" + owner.RegisteredAppSubject))
	return hex.EncodeToString(digest[:])
}

func (store *AssetStore) lockAssetPaths(ownerKey string, paths ...string) func() {
	keys := append([]string(nil), paths...)
	sort.Strings(keys)
	locks := make([]*sync.Mutex, 0, len(keys))
	store.mu.Lock()
	for _, path := range keys {
		key := ownerKey + "\x00" + path
		lock := store.pathLocks[key]
		if lock == nil {
			lock = &sync.Mutex{}
			store.pathLocks[key] = lock
		}
		locks = append(locks, lock)
	}
	store.mu.Unlock()
	for _, lock := range locks {
		lock.Lock()
	}
	return func() {
		for index := len(locks) - 1; index >= 0; index-- {
			locks[index].Unlock()
		}
	}
}

func acquireAssetStream(ctx context.Context, state *assetOwnerState) error {
	select {
	case state.streams <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func releaseAssetStream(state *assetOwnerState) { <-state.streams }

func (store *AssetStore) materializeAssetRoots(ownerRoot string) (string, string, error) {
	objectsRoot := filepath.Join(ownerRoot, "assets", "objects")
	candidatesRoot := filepath.Join(ownerRoot, "internal", "asset-candidates")
	for _, root := range []string{objectsRoot, candidatesRoot} {
		if err := materializeRoot(store.dataRoot, root); err != nil {
			return "", "", ErrAssetUnavailable
		}
	}
	return objectsRoot, candidatesRoot, nil
}

// Only the admitted owner's first write can clean its abandoned candidates.
// The per-owner lock keeps that cleanup ahead of every live candidate.
func (state *assetOwnerState) prepareCandidates(root string) error {
	state.candidatesMu.Lock()
	defer state.candidatesMu.Unlock()
	if state.candidatesReady {
		return nil
	}
	children, err := os.ReadDir(root)
	if err != nil {
		return ErrAssetUnavailable
	}
	for _, child := range children {
		if !child.Type().IsRegular() {
			return ErrAssetUnavailable
		}
		if err := os.Remove(filepath.Join(root, child.Name())); err != nil {
			return ErrAssetUnavailable
		}
	}
	state.candidatesReady = true
	return nil
}

func assetObjectPath(objectsRoot string, relativePath string) (string, error) {
	normalized, err := NormalizeAssetRelativePath(relativePath)
	if err != nil {
		return "", err
	}
	payloadName := path.Base(normalized)
	payload, err := encodedLogicalPath(objectsRoot, normalized, payloadName)
	if err != nil {
		return "", err
	}
	return payload, nil
}

func assetMetadataPath(payloadPath string) string {
	if runtime.GOOS == "windows" {
		return payloadPath + assetMetadataStream
	}
	return payloadPath + assetMetadataSuffix
}

func (store *AssetStore) readRecord(ctx context.Context, objectsRoot string, relativePath string) (AssetRecord, error) {
	target, err := assetObjectPath(objectsRoot, relativePath)
	if err != nil {
		return AssetRecord{}, err
	}
	if _, err := ensureManagedParent(objectsRoot, target, false); err != nil {
		return AssetRecord{}, ErrAssetUnavailable
	} else if _, statErr := os.Lstat(target); errors.Is(statErr, os.ErrNotExist) {
		return AssetRecord{}, ErrAssetNotFound
	}
	file, metadata, err := openAssetMetadata(target)
	if err != nil {
		return AssetRecord{}, err
	}
	if closeErr := file.Close(); closeErr != nil {
		return AssetRecord{}, ErrAssetUnavailable
	}
	normalized, _ := NormalizeAssetRelativePath(relativePath)
	return metadata.public(normalized), nil
}

func openAndVerifyAsset(ctx context.Context, target string) (*os.File, assetDiskMetadata, error) {
	file, metadata, err := openAssetMetadata(target)
	if err != nil {
		return nil, assetDiskMetadata{}, err
	}
	fail := func(result error) (*os.File, assetDiskMetadata, error) {
		_ = file.Close()
		return nil, assetDiskMetadata{}, result
	}
	hasher := sha256.New()
	if _, err := copyAssetReader(ctx, io.Discard, hasher, io.NewSectionReader(file, 0, metadata.SizeBytes), metadata.SizeBytes); err != nil {
		return fail(err)
	}
	if !strings.EqualFold(metadata.SHA256, "sha256:"+hex.EncodeToString(hasher.Sum(nil))) {
		return fail(ErrAssetCorrupt)
	}
	return file, metadata, nil
}

// openAssetMetadata validates committed metadata separate from payload bytes
// shape without hashing the payload. Stat and list remain metadata operations;
// body integrity is verified by Open before read metadata is emitted.
func openAssetMetadata(target string) (*os.File, assetDiskMetadata, error) {
	linkInfo, linkErr := os.Lstat(target)
	if errors.Is(linkErr, os.ErrNotExist) {
		return nil, assetDiskMetadata{}, fmt.Errorf("%w: payload file missing", ErrAssetNotFound)
	}
	if linkErr != nil || linkInfo.Mode()&os.ModeSymlink != 0 || !linkInfo.Mode().IsRegular() {
		return nil, assetDiskMetadata{}, ErrAssetCorrupt
	}
	file, err := openCommittedAssetFile(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil, assetDiskMetadata{}, ErrAssetNotFound
	}
	if err != nil {
		return nil, assetDiskMetadata{}, ErrAssetUnavailable
	}
	fail := func(result error) (*os.File, assetDiskMetadata, error) {
		_ = file.Close()
		return nil, assetDiskMetadata{}, result
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return fail(ErrAssetCorrupt)
	}
	metadataBytes, err := os.ReadFile(assetMetadataPath(target))
	if errors.Is(err, os.ErrNotExist) {
		return fail(fmt.Errorf("%w: asset metadata missing", ErrAssetNotFound))
	}
	if err != nil || len(metadataBytes) == 0 || len(metadataBytes) > assetMaxMetadataBytes {
		return fail(ErrAssetCorrupt)
	}
	var metadata assetDiskMetadata
	if err := json.Unmarshal(metadataBytes, &metadata); err != nil || metadata.SizeBytes != info.Size() ||
		metadata.SizeBytes < 0 || metadata.SHA256 == "" || metadata.CreatedAt.IsZero() || metadata.ModifiedAt.IsZero() {
		return fail(ErrAssetCorrupt)
	}
	normalizedMediaType, mediaErr := normalizeAssetMediaType(metadata.MediaType)
	if mediaErr != nil || normalizedMediaType != metadata.MediaType || len(metadata.SHA256) != len("sha256:")+sha256.Size*2 ||
		!strings.HasPrefix(metadata.SHA256, "sha256:") {
		return fail(ErrAssetCorrupt)
	}
	if _, digestErr := hex.DecodeString(strings.TrimPrefix(metadata.SHA256, "sha256:")); digestErr != nil || metadata.SHA256 != strings.ToLower(metadata.SHA256) {
		return fail(ErrAssetCorrupt)
	}
	return file, metadata, nil
}

func writeAssetMetadata(payloadPath string, metadata assetDiskMetadata) error {
	encoded, err := json.Marshal(metadata)
	if err != nil || len(encoded) == 0 || len(encoded) > assetMaxMetadataBytes {
		return ErrAssetUnavailable
	}
	if err := os.WriteFile(assetMetadataPath(payloadPath), encoded, 0o600); err != nil {
		return ErrAssetUnavailable
	}
	return nil
}

func removeAssetMetadata(payloadPath string) error {
	err := os.Remove(assetMetadataPath(payloadPath))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func commitAssetCandidate(source string, target string) error {
	if err := replaceLocalAppJSONFile(source, target); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		return nil
	}
	return replaceLocalAppJSONFile(assetMetadataPath(source), assetMetadataPath(target))
}

func removeAssetPayload(target string) error {
	if runtime.GOOS != "windows" {
		if err := removeAssetMetadata(target); err != nil {
			return err
		}
	}
	return os.Remove(target)
}

func moveAssetPayload(source string, target string) error {
	if err := replaceLocalAppJSONFile(source, target); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		return nil
	}
	return replaceLocalAppJSONFile(assetMetadataPath(source), assetMetadataPath(target))
}

func (store *AssetStore) listRecords(ctx context.Context, objectsRoot string) ([]AssetRecord, error) {
	if info, err := os.Lstat(objectsRoot); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return nil, ErrAssetUnavailable
	}
	records := make([]AssetRecord, 0)
	err := filepath.WalkDir(objectsRoot, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return ErrAssetUnavailable
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return ErrAssetCorrupt
		}
		if entry.IsDir() || runtime.GOOS != "windows" && strings.HasSuffix(entry.Name(), assetMetadataSuffix) {
			return nil
		}
		logical, err := decodeLogicalPath(objectsRoot, current, entry.Name())
		if err != nil {
			return ErrAssetCorrupt
		}
		if path.Base(logical) != entry.Name() {
			// Pre-cut self-contained object.asset files and unrelated files are
			// not current committed payloads and never become live compatibility
			// truth. Exact path lookup also treats them as absent.
			return nil
		}
		record, err := store.readRecord(ctx, objectsRoot, logical)
		if errors.Is(err, ErrAssetNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		records = append(records, record)
		return nil
	})
	return records, err
}

func (store *AssetStore) ensureAssetIndex(ctx context.Context, state *assetOwnerState, objectsRoot string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if state.indexReady {
		return nil
	}
	records, err := store.listRecords(ctx, objectsRoot)
	if err != nil {
		return err
	}
	sort.Slice(records, func(i, j int) bool { return records[i].RelativePath < records[j].RelativePath })
	var used int64
	for _, record := range records {
		used += record.SizeBytes
	}
	state.records, state.usedBytes, state.indexReady = records, used, true
	return nil
}

func (state *assetOwnerState) updateAsset(key string, next *AssetRecord) {
	i := sort.Search(len(state.records), func(i int) bool { return state.records[i].RelativePath >= key })
	if i < len(state.records) && state.records[i].RelativePath == key {
		state.usedBytes -= state.records[i].SizeBytes
		if next == nil {
			state.records = slices.Delete(state.records, i, i+1)
		} else {
			state.records[i] = *next
		}
	} else if next != nil {
		state.records = slices.Insert(state.records, i, *next)
	}
	if next != nil {
		state.usedBytes += next.SizeBytes
	}
}

func normalizeAssetMediaType(value string) (string, error) {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return "", nil
	}
	if len([]byte(value)) > 255 || strings.IndexFunc(value, func(character rune) bool { return character < 0x20 || character == 0x7f }) >= 0 {
		return "", ErrAssetMediaInvalid
	}
	if _, _, err := mime.ParseMediaType(value); err != nil {
		return "", ErrAssetMediaInvalid
	}
	return value, nil
}

func copyAssetBody(ctx context.Context, destination io.Writer, hasher hash.Hash, source io.Reader, limit int64) (int64, error) {
	return copyAssetReader(ctx, io.MultiWriter(destination, hasher), nil, source, limit)
}

func copyAssetReader(ctx context.Context, destination io.Writer, hasher hash.Hash, source io.Reader, limit int64) (int64, error) {
	buffer := make([]byte, AssetChunkBytes)
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return total, err
		}
		read, readErr := source.Read(buffer)
		if read > 0 {
			total += int64(read)
			if total > limit {
				return total, ErrAssetTooLarge
			}
			if _, err := destination.Write(buffer[:read]); err != nil {
				return total, ErrAssetUnavailable
			}
			if hasher != nil {
				_, _ = hasher.Write(buffer[:read])
			}
		}
		if readErr != nil {
			if readErr == io.EOF {
				return total, nil
			}
			return total, readErr
		}
	}
}

func (metadata assetDiskMetadata) public(relativePath string) AssetRecord {
	return AssetRecord{
		RelativePath: relativePath, MediaType: metadata.MediaType, SizeBytes: metadata.SizeBytes,
		SHA256: strings.ToLower(metadata.SHA256), CreatedAt: metadata.CreatedAt.UTC(), ModifiedAt: metadata.ModifiedAt.UTC(),
	}
}

type assetFileBody struct {
	reader  *io.SectionReader
	file    *os.File
	ctx     context.Context
	release func()
	once    sync.Once
}

func (body *assetFileBody) Read(payload []byte) (int, error) {
	if err := body.ctx.Err(); err != nil {
		return 0, err
	}
	return body.reader.Read(payload)
}

func (body *assetFileBody) Seek(offset int64, whence int) (int64, error) {
	if err := body.ctx.Err(); err != nil {
		return 0, err
	}
	return body.reader.Seek(offset, whence)
}

func (body *assetFileBody) Close() error {
	var err error
	body.once.Do(func() {
		err = body.file.Close()
		body.release()
	})
	return err
}

func removeEmptyAssetParents(root string, current string) {
	for within(root, current) {
		if err := os.Remove(current); err != nil {
			return
		}
		current = filepath.Dir(current)
	}
}

type assetCursorPayload struct {
	OwnerKey string `json:"owner"`
	Prefix   string `json:"prefix"`
	After    string `json:"after"`
}

func (store *AssetStore) issueCursor(payload assetCursorPayload) (string, error) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", ErrAssetCursorInvalid
	}
	signature := hmac.New(sha256.New, store.cursorKey[:])
	_, _ = signature.Write(encoded)
	value := append(encoded, signature.Sum(nil)...)
	return base64.RawURLEncoding.EncodeToString(value), nil
}

func (store *AssetStore) parseCursor(value string) (assetCursorPayload, error) {
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || len(decoded) <= sha256.Size || base64.RawURLEncoding.EncodeToString(decoded) != value {
		return assetCursorPayload{}, ErrAssetCursorInvalid
	}
	payloadBytes := decoded[:len(decoded)-sha256.Size]
	signatureBytes := decoded[len(decoded)-sha256.Size:]
	signature := hmac.New(sha256.New, store.cursorKey[:])
	_, _ = signature.Write(payloadBytes)
	if !hmac.Equal(signature.Sum(nil), signatureBytes) {
		return assetCursorPayload{}, ErrAssetCursorInvalid
	}
	var payload assetCursorPayload
	if err := json.Unmarshal(payloadBytes, &payload); err != nil || payload.OwnerKey == "" || payload.After == "" {
		return assetCursorPayload{}, ErrAssetCursorInvalid
	}
	return payload, nil
}

func (store *AssetStore) debugObjectPath(owner ManagedOwner, relativePath string) (string, error) {
	ownerRoot, _, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return "", err
	}
	return assetObjectPath(filepath.Join(ownerRoot, "assets", "objects"), relativePath)
}

func (store *AssetStore) debugMetadataPath(owner ManagedOwner, relativePath string) (string, error) {
	ownerRoot, _, err := managedOwnerRoot(store.dataRoot, owner)
	if err != nil {
		return "", err
	}
	payload, err := assetObjectPath(filepath.Join(ownerRoot, "assets", "objects"), relativePath)
	if err != nil {
		return "", err
	}
	return assetMetadataPath(payload), nil
}
