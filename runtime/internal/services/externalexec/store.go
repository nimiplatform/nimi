package externalexec

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
)

const (
	// StatePartitionSubdir is the directory name created strictly under the
	// current Runtime's private protected state partition (r012).
	StatePartitionSubdir = "external_executors"

	executorsFileName       = "executors.json"
	targetsFileName         = "targets.json"
	ollamaSnapshotsFileName = "ollama_snapshots.json"
	executorSecretPrefix    = "extexec-"
	jobCredentialPrefix     = "extexec-job-"
)

var (
	// ErrStateRootRequired reports that no Runtime private protected state root was provided.
	ErrStateRootRequired = errors.New("externalexec store: private protected state root is required")
	// ErrExecutorNotFound reports that no matching ExternalExecutor exists for the owner.
	ErrExecutorNotFound = errors.New("externalexec store: executor not found")
	// ErrTargetNotFound reports that no matching saved ExternalTarget exists for the owner.
	ErrTargetNotFound = errors.New("externalexec store: target not found")
	// ErrExecutorLimitExceeded reports that the per-account ExternalExecutor limit was reached.
	ErrExecutorLimitExceeded = errors.New("externalexec store: external executor limit exceeded")
	// ErrStaleExecutorGeneration reports that an operation raced with a newer executor generation.
	ErrStaleExecutorGeneration = errors.New("externalexec store: executor generation changed")
	// ErrUnsupportedOllamaSnapshotSchema reports that a persisted or incoming snapshot schema is unsupported.
	ErrUnsupportedOllamaSnapshotSchema = errors.New("externalexec store: unsupported ollama snapshot schema version")
)

// ExecutorRecord is the persisted non-secret representation of an ExternalExecutor.
// Credentials are never stored in this struct; they live solely in SecretStore.
type ExecutorRecord struct {
	ExecutorID     string                       `json:"executor_id"`
	OwnerAccountID string                       `json:"owner_account_id"`
	DisplayName    string                       `json:"display_name"`
	AdapterKind    externalexec.AdapterKind     `json:"adapter_kind"`
	Locality       externalexec.Locality        `json:"locality"`
	BaseURL        string                       `json:"base_url"`
	AuthKind       externalexec.AuthKind        `json:"auth_kind"`
	HasCredential  bool                         `json:"has_credential"`
	Status         externalexec.ExecutorStatus  `json:"status"`
	Generation     uint64                       `json:"generation"`
	CreatedAt      int64                        `json:"created_at"`
	UpdatedAt      int64                        `json:"updated_at"`
	DeletePending  bool                         `json:"delete_pending,omitempty"`
	LastHealth     *externalexec.EndpointHealth `json:"last_health,omitempty"`
}

// Clone returns a deep copy of ExecutorRecord.
func (r ExecutorRecord) Clone() ExecutorRecord {
	cp := r
	if r.LastHealth != nil {
		h := *r.LastHealth
		cp.LastHealth = &h
	}
	return cp
}

// TargetRecord is the persisted management-only representation of a saved ExternalTarget.
// Updating a target updates this record in place without creating a revision store.
type TargetRecord struct {
	TargetID           string                              `json:"target_id"`
	ExecutorID         string                              `json:"executor_id"`
	OwnerAccountID     string                              `json:"owner_account_id"`
	DisplayName        string                              `json:"display_name"`
	CapabilityContract string                              `json:"capability_contract"`
	SupportedFeatures  []string                            `json:"supported_features,omitempty"`
	ContentSHA256      string                              `json:"content_sha256"`
	ComfyWorkflow      *externalexec.ComfyWorkflowTemplate `json:"comfy_workflow,omitempty"`
	CreatedAt          int64                               `json:"created_at"`
	UpdatedAt          int64                               `json:"updated_at"`
}

// Clone returns a deep copy of TargetRecord.
func (r TargetRecord) Clone() TargetRecord {
	cp := r
	cp.SupportedFeatures = append([]string(nil), r.SupportedFeatures...)
	cp.ComfyWorkflow = r.ComfyWorkflow.Clone()
	return cp
}

// ExecutorMutations describes validated partial mutations applied atomically by UpdateExecutor.
type ExecutorMutations struct {
	DisplayName     *string
	Locality        *externalexec.Locality
	BaseURL         *string
	AuthKind        *externalexec.AuthKind
	BearerToken     *string
	ClearCredential bool
	Status          *externalexec.ExecutorStatus
}

// StoreOption configures optional Store collaborators.
type StoreOption func(*Store)

// WithClock overrides the wall clock for deterministic tests.
func WithClock(clock func() time.Time) StoreOption {
	return func(s *Store) { s.clock = clock }
}

// @nimi-authority: rule.nimi.runtime.service-operations.r012
// Store persists account-isolated ExternalExecutor and saved ExternalTarget records
// strictly under filepath.Join(stateRoot, "external_executors") within the current
// Runtime's private protected state partition, and stores optional Bearer tokens
// solely in connector.SecretStore.
type Store struct {
	mu                  sync.Mutex
	stateDir            string
	executorsPath       string
	targetsPath         string
	ollamaSnapshotsPath string
	secretStore         connector.SecretStore
	clock               func() time.Time
}

// StatePartitionDir returns filepath.Join(stateRoot, "external_executors").
func StatePartitionDir(stateRoot string) string {
	trimmed := strings.TrimSpace(stateRoot)
	if trimmed == "" {
		return ""
	}
	return filepath.Join(trimmed, StatePartitionSubdir)
}

// NewStore creates a Store persisted under filepath.Join(stateRoot, "external_executors").
// When secretStore is nil, BEARER_TOKEN credential operations fail closed while
// auth_kind == NONE executors continue to work cleanly.
func NewStore(stateRoot string, secretStore connector.SecretStore, options ...StoreOption) *Store {
	if secretStore == nil {
		secretStore = newUnavailableSecretStore()
	}
	dir := StatePartitionDir(stateRoot)
	s := &Store{
		stateDir:    dir,
		secretStore: secretStore,
	}
	if dir != "" {
		s.executorsPath = filepath.Join(dir, executorsFileName)
		s.targetsPath = filepath.Join(dir, targetsFileName)
		s.ollamaSnapshotsPath = filepath.Join(dir, ollamaSnapshotsFileName)
	}
	for _, opt := range options {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// NewStoreWithMemorySecrets is a test helper that uses an in-memory SecretStore.
func NewStoreWithMemorySecrets(stateRoot string, options ...StoreOption) *Store {
	return NewStore(stateRoot, NewMemorySecretStore(), options...)
}

// StateDir returns the resolved Runtime-private state directory.
func (s *Store) StateDir() string {
	if s == nil {
		return ""
	}
	return s.stateDir
}

func (s *Store) now() time.Time {
	if s != nil && s.clock != nil {
		return s.clock().UTC()
	}
	return time.Now().UTC()
}

// CreateExecutor persists a new account-owned ExternalExecutor with Generation=1.
func (s *Store) CreateExecutor(rec ExecutorRecord, bearerToken string, maxPerAccount int) (ExecutorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return ExecutorRecord{}, err
	}
	rec.OwnerAccountID = strings.TrimSpace(rec.OwnerAccountID)
	if rec.OwnerAccountID == "" {
		return ExecutorRecord{}, errors.New("create external executor: owner account id is required")
	}
	if rec.ExecutorID == "" {
		rec.ExecutorID = ulid.Make().String()
	} else {
		sanitized, err := sanitizeResourceID("executor_id", rec.ExecutorID)
		if err != nil {
			return ExecutorRecord{}, fmt.Errorf("create external executor: %w", err)
		}
		rec.ExecutorID = sanitized
	}
	if !rec.AdapterKind.Valid() {
		return ExecutorRecord{}, fmt.Errorf("create external executor: invalid adapter_kind %q", rec.AdapterKind)
	}
	if !rec.Locality.Valid() {
		return ExecutorRecord{}, fmt.Errorf("create external executor: invalid locality %q", rec.Locality)
	}
	if !rec.AuthKind.Valid() {
		return ExecutorRecord{}, fmt.Errorf("create external executor: invalid auth_kind %q", rec.AuthKind)
	}
	if rec.Status == "" {
		rec.Status = externalexec.StatusActive
	}
	if !rec.Status.Valid() {
		return ExecutorRecord{}, fmt.Errorf("create external executor: invalid status %q", rec.Status)
	}

	records, err := s.loadExecutorsLocked()
	if err != nil {
		return ExecutorRecord{}, fmt.Errorf("create external executor: %w", err)
	}
	accountCount := 0
	for _, existing := range records {
		if existing.ExecutorID == rec.ExecutorID {
			return ExecutorRecord{}, fmt.Errorf("create external executor: executor %q already exists", rec.ExecutorID)
		}
		if !existing.DeletePending && existing.OwnerAccountID == rec.OwnerAccountID {
			accountCount++
		}
	}
	if maxPerAccount > 0 && accountCount >= maxPerAccount {
		return ExecutorRecord{}, ErrExecutorLimitExceeded
	}

	wroteSecret := false
	switch rec.AuthKind {
	case externalexec.AuthNone:
		if strings.TrimSpace(bearerToken) != "" {
			return ExecutorRecord{}, errors.New("create external executor: bearer_token is forbidden when auth_kind is none")
		}
		rec.HasCredential = false
	case externalexec.AuthBearerToken:
		validatedToken, tokenErr := validateBearerToken(bearerToken)
		if tokenErr != nil {
			return ExecutorRecord{}, fmt.Errorf("create external executor: %w", tokenErr)
		}
		if err := s.writeExecutorSecretLocked(rec.ExecutorID, validatedToken); err != nil {
			return ExecutorRecord{}, fmt.Errorf("create external executor: write credential: %w", err)
		}
		rec.HasCredential = true
		wroteSecret = true
	}

	nowMs := s.now().UnixMilli()
	rec.Generation = 1
	rec.CreatedAt = nowMs
	rec.UpdatedAt = nowMs
	rec.DeletePending = false

	records = append(records, rec)
	if err := s.persistExecutorsLocked(records); err != nil {
		if wroteSecret {
			_ = s.deleteExecutorSecretLocked(rec.ExecutorID)
		}
		return ExecutorRecord{}, fmt.Errorf("create external executor: %w", err)
	}
	return rec.Clone(), nil
}

// GetExecutor returns an account-owned ExternalExecutor by ID.
func (s *Store) GetExecutor(accountID, executorID string) (ExecutorRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getExecutorLocked(accountID, executorID)
}

// ListExecutors returns all active/disabled (non-delete-pending) ExternalExecutors owned by accountID.
func (s *Store) ListExecutors(accountID string) ([]ExecutorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return nil, err
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return nil, nil
	}
	records, err := s.loadExecutorsLocked()
	if err != nil {
		return nil, fmt.Errorf("list external executors: %w", err)
	}
	out := make([]ExecutorRecord, 0, len(records))
	for _, r := range records {
		if !r.DeletePending && r.OwnerAccountID == accountID {
			out = append(out, r.Clone())
		}
	}
	return out, nil
}

// UpdateExecutor applies validated mutations to an account-owned ExternalExecutor,
// monotonically incrementing Generation whenever base_url, auth_kind, or credential changes.
func (s *Store) UpdateExecutor(accountID, executorID string, mut ExecutorMutations) (ExecutorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return ExecutorRecord{}, err
	}
	accountID = strings.TrimSpace(accountID)
	sanitizedID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return ExecutorRecord{}, fmt.Errorf("update external executor: %w", err)
	}

	records, err := s.loadExecutorsLocked()
	if err != nil {
		return ExecutorRecord{}, fmt.Errorf("update external executor: %w", err)
	}
	idx := -1
	for i, r := range records {
		if r.ExecutorID == sanitizedID && !r.DeletePending && r.OwnerAccountID == accountID {
			idx = i
			break
		}
	}
	if idx == -1 {
		return ExecutorRecord{}, ErrExecutorNotFound
	}

	rec := records[idx].Clone()
	nextAuthKind := rec.AuthKind
	if mut.AuthKind != nil {
		if !mut.AuthKind.Valid() {
			return ExecutorRecord{}, fmt.Errorf("update external executor: invalid auth_kind %q", *mut.AuthKind)
		}
		nextAuthKind = *mut.AuthKind
	}

	if mut.ClearCredential && mut.BearerToken != nil && strings.TrimSpace(*mut.BearerToken) != "" {
		return ExecutorRecord{}, errors.New("update external executor: clear_credential and bearer_token are mutually exclusive")
	}

	bumpGeneration := false
	clearHealth := false

	if mut.DisplayName != nil {
		rec.DisplayName = strings.TrimSpace(*mut.DisplayName)
	}
	if mut.Locality != nil && *mut.Locality != rec.Locality {
		if !mut.Locality.Valid() {
			return ExecutorRecord{}, fmt.Errorf("update external executor: invalid locality %q", *mut.Locality)
		}
		rec.Locality = *mut.Locality
		clearHealth = true
	}
	if mut.BaseURL != nil && *mut.BaseURL != rec.BaseURL {
		rec.BaseURL = *mut.BaseURL
		bumpGeneration = true
		clearHealth = true
	}
	if mut.Status != nil {
		if !mut.Status.Valid() {
			return ExecutorRecord{}, fmt.Errorf("update external executor: invalid status %q", *mut.Status)
		}
		rec.Status = *mut.Status
	}

	authChanged := nextAuthKind != rec.AuthKind
	if authChanged {
		bumpGeneration = true
		clearHealth = true
	}

	switch nextAuthKind {
	case externalexec.AuthNone:
		if mut.BearerToken != nil && strings.TrimSpace(*mut.BearerToken) != "" {
			return ExecutorRecord{}, errors.New("update external executor: bearer_token is forbidden when auth_kind is none")
		}
		if rec.HasCredential || rec.AuthKind == externalexec.AuthBearerToken {
			if err := s.deleteExecutorSecretLocked(rec.ExecutorID); err != nil && !errors.Is(err, ErrProtectedExternalExecCustodyRequired) {
				return ExecutorRecord{}, fmt.Errorf("update external executor: delete credential: %w", err)
			}
			if rec.HasCredential {
				bumpGeneration = true
				clearHealth = true
			}
		}
		rec.AuthKind = externalexec.AuthNone
		rec.HasCredential = false
	case externalexec.AuthBearerToken:
		if mut.ClearCredential {
			if rec.HasCredential {
				if err := s.deleteExecutorSecretLocked(rec.ExecutorID); err != nil {
					return ExecutorRecord{}, fmt.Errorf("update external executor: clear credential: %w", err)
				}
				bumpGeneration = true
				clearHealth = true
			}
			rec.AuthKind = externalexec.AuthBearerToken
			rec.HasCredential = false
		} else if mut.BearerToken != nil {
			validatedToken, tokenErr := validateBearerToken(*mut.BearerToken)
			if tokenErr != nil {
				return ExecutorRecord{}, fmt.Errorf("update external executor: %w", tokenErr)
			}
			if err := s.writeExecutorSecretLocked(rec.ExecutorID, validatedToken); err != nil {
				return ExecutorRecord{}, fmt.Errorf("update external executor: write credential: %w", err)
			}
			rec.AuthKind = externalexec.AuthBearerToken
			rec.HasCredential = true
			bumpGeneration = true
			clearHealth = true
		} else {
			if authChanged && !rec.HasCredential {
				return ExecutorRecord{}, errors.New("update external executor: bearer_token is required when switching to bearer_token auth")
			}
			rec.AuthKind = externalexec.AuthBearerToken
		}
	}

	if bumpGeneration {
		rec.Generation++
	}
	if clearHealth {
		rec.LastHealth = nil
	}
	rec.UpdatedAt = s.now().UnixMilli()

	records[idx] = rec
	if err := s.persistExecutorsLocked(records); err != nil {
		return ExecutorRecord{}, fmt.Errorf("update external executor: %w", err)
	}
	if bumpGeneration {
		if err := s.deleteOllamaSnapshotsForExecutorLocked(rec.ExecutorID); err != nil {
			return ExecutorRecord{}, fmt.Errorf("update external executor: invalidate ollama snapshots: %w", err)
		}
	}
	return rec.Clone(), nil
}

// DeleteExecutor performs a compensating delete of an account-owned ExternalExecutor,
// its stored credential (if any), and its saved ExternalTargets.
func (s *Store) DeleteExecutor(accountID, executorID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return false, err
	}
	accountID = strings.TrimSpace(accountID)
	sanitizedID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return false, fmt.Errorf("delete external executor: %w", err)
	}

	records, err := s.loadExecutorsLocked()
	if err != nil {
		return false, fmt.Errorf("delete external executor: %w", err)
	}
	idx := -1
	for i, r := range records {
		if r.ExecutorID == sanitizedID && !r.DeletePending && r.OwnerAccountID == accountID {
			idx = i
			break
		}
	}
	if idx == -1 {
		return false, nil
	}

	hadSecret := records[idx].HasCredential || records[idx].AuthKind == externalexec.AuthBearerToken

	// Step 1: mark delete_pending durably.
	records[idx].DeletePending = true
	if err := s.persistExecutorsLocked(records); err != nil {
		return false, fmt.Errorf("delete external executor: mark delete_pending: %w", err)
	}

	// Step 2: delete credential from SecretStore when configured.
	if hadSecret {
		_ = s.deleteExecutorSecretLocked(sanitizedID)
	}

	// Step 3: delete saved targets and persisted Ollama snapshots owned by this executor.
	if err := s.deleteTargetsForExecutorLocked(accountID, sanitizedID); err != nil {
		return false, fmt.Errorf("delete external executor: remove targets: %w", err)
	}
	if err := s.deleteOllamaSnapshotsForExecutorLocked(sanitizedID); err != nil {
		return false, fmt.Errorf("delete external executor: remove ollama snapshots: %w", err)
	}

	// Step 4: remove executor record.
	records = append(records[:idx], records[idx+1:]...)
	if err := s.persistExecutorsLocked(records); err != nil {
		return false, fmt.Errorf("delete external executor: remove registry entry: %w", err)
	}
	return true, nil
}

// SaveHealthCheck persists LastHealth only if the executor configuration has not moved on.
func (s *Store) SaveHealthCheck(captured ExecutorRecord, health externalexec.EndpointHealth) (ExecutorRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return ExecutorRecord{}, false, err
	}
	records, err := s.loadExecutorsLocked()
	if err != nil {
		return ExecutorRecord{}, false, fmt.Errorf("save health check: %w", err)
	}
	for i := range records {
		current := &records[i]
		if current.ExecutorID != captured.ExecutorID || current.DeletePending {
			continue
		}
		if current.OwnerAccountID != captured.OwnerAccountID ||
			current.Generation != captured.Generation ||
			current.Locality != captured.Locality ||
			current.Status != captured.Status ||
			current.BaseURL != captured.BaseURL ||
			current.AuthKind != captured.AuthKind {
			return current.Clone(), false, nil
		}
		if current.LastHealth != nil && !current.LastHealth.CheckedAt.IsZero() && !health.CheckedAt.IsZero() && current.LastHealth.CheckedAt.After(health.CheckedAt) {
			return current.Clone(), false, nil
		}
		hCopy := health
		current.LastHealth = &hCopy
		if err := s.persistExecutorsLocked(records); err != nil {
			return ExecutorRecord{}, false, fmt.Errorf("save health check: %w", err)
		}
		return current.Clone(), true, nil
	}
	return ExecutorRecord{}, false, nil
}

// SaveTarget creates a new saved ExternalTarget (when TargetID is empty) or
// updates an existing target in place (when TargetID is non-empty) without
// creating a revision store or breaking AIConfig references.
func (s *Store) SaveTarget(rec TargetRecord) (TargetRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return TargetRecord{}, err
	}
	rec.OwnerAccountID = strings.TrimSpace(rec.OwnerAccountID)
	if rec.OwnerAccountID == "" {
		return TargetRecord{}, errors.New("save external target: owner account id is required")
	}
	execRecord, found, err := s.getExecutorLocked(rec.OwnerAccountID, rec.ExecutorID)
	if err != nil {
		return TargetRecord{}, fmt.Errorf("save external target: %w", err)
	}
	if !found {
		return TargetRecord{}, ErrExecutorNotFound
	}
	rec.ExecutorID = execRecord.ExecutorID

	targets, err := s.loadTargetsLocked()
	if err != nil {
		return TargetRecord{}, fmt.Errorf("save external target: %w", err)
	}

	nowMs := s.now().UnixMilli()
	if strings.TrimSpace(rec.TargetID) == "" {
		rec.TargetID = ulid.Make().String()
		rec.CreatedAt = nowMs
		rec.UpdatedAt = nowMs
		targets = append(targets, rec.Clone())
		if err := s.persistTargetsLocked(targets); err != nil {
			return TargetRecord{}, fmt.Errorf("save external target: %w", err)
		}
		return rec.Clone(), nil
	}

	sanitizedTargetID, err := sanitizeResourceID("target_id", rec.TargetID)
	if err != nil {
		return TargetRecord{}, fmt.Errorf("save external target: %w", err)
	}
	idx := -1
	for i, existing := range targets {
		if existing.TargetID == sanitizedTargetID &&
			existing.ExecutorID == rec.ExecutorID &&
			existing.OwnerAccountID == rec.OwnerAccountID {
			idx = i
			break
		}
	}
	if idx == -1 {
		return TargetRecord{}, ErrTargetNotFound
	}

	updated := rec.Clone()
	updated.TargetID = sanitizedTargetID
	updated.CreatedAt = targets[idx].CreatedAt
	updated.UpdatedAt = nowMs
	targets[idx] = updated
	if err := s.persistTargetsLocked(targets); err != nil {
		return TargetRecord{}, fmt.Errorf("save external target: %w", err)
	}
	return updated.Clone(), nil
}

// GetTarget returns a saved ExternalTarget owned by accountID under executorID.
func (s *Store) GetTarget(accountID, executorID, targetID string) (TargetRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getTargetLocked(accountID, executorID, targetID)
}

// DeleteTarget deletes one saved ExternalTarget owned by accountID under executorID.
func (s *Store) DeleteTarget(accountID, executorID, targetID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return false, err
	}
	accountID = strings.TrimSpace(accountID)
	sanitizedExecID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return false, fmt.Errorf("delete external target: %w", err)
	}
	sanitizedTargetID, err := sanitizeResourceID("target_id", targetID)
	if err != nil {
		return false, fmt.Errorf("delete external target: %w", err)
	}

	targets, err := s.loadTargetsLocked()
	if err != nil {
		return false, fmt.Errorf("delete external target: %w", err)
	}
	idx := -1
	for i, t := range targets {
		if t.TargetID == sanitizedTargetID &&
			t.ExecutorID == sanitizedExecID &&
			t.OwnerAccountID == accountID {
			idx = i
			break
		}
	}
	if idx == -1 {
		return false, nil
	}

	targets = append(targets[:idx], targets[idx+1:]...)
	if err := s.persistTargetsLocked(targets); err != nil {
		return false, fmt.Errorf("delete external target: %w", err)
	}
	return true, nil
}

// ListTargets returns saved ExternalTargets owned by accountID, optionally filtered
// by executorID and capabilityContract.
func (s *Store) ListTargets(accountID, executorID, capabilityContract string) ([]TargetRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return nil, err
	}
	accountID = strings.TrimSpace(accountID)
	executorID = strings.TrimSpace(executorID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	if accountID == "" {
		return nil, nil
	}

	targets, err := s.loadTargetsLocked()
	if err != nil {
		return nil, fmt.Errorf("list external targets: %w", err)
	}
	out := make([]TargetRecord, 0, len(targets))
	for _, t := range targets {
		if t.OwnerAccountID != accountID {
			continue
		}
		if executorID != "" && t.ExecutorID != executorID {
			continue
		}
		if capabilityContract != "" && t.CapabilityContract != capabilityContract {
			continue
		}
		out = append(out, t.Clone())
	}
	return out, nil
}

// CaptureEndpoint atomically loads an owned ExternalExecutor record and its
// optional Bearer token under the store mutex.
func (s *Store) CaptureEndpoint(accountID, executorID string) (ExecutorRecord, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return ExecutorRecord{}, "", err
	}
	if !found {
		return ExecutorRecord{}, "", ErrExecutorNotFound
	}
	if rec.AuthKind == externalexec.AuthNone {
		return rec, "", nil
	}
	if !rec.HasCredential {
		return rec, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
	}
	secret, ok, err := s.readExecutorSecretLocked(rec.ExecutorID)
	if err != nil {
		return rec, "", grpcerr.WrapWithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING,
			err,
			grpcerr.ReasonOptions{Message: "external executor protected credential custody unavailable"},
		)
	}
	if !ok || strings.TrimSpace(secret) == "" {
		return rec, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
	}
	return rec, secret, nil
}

// @nimi-authority: rule.nimi.runtime.service-operations.r041
// CheckExecutionAccess verifies that executorID is owned by accountID, active,
// has credentials when auth_kind == bearer_token, and (when expectedGeneration > 0)
// matches expectedGeneration.
func (s *Store) CheckExecutionAccess(accountID, executorID string, expectedGeneration uint64) (ExecutorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.checkExecutionAccessLocked(accountID, executorID, expectedGeneration)
}

// OpenCredentialForCapture verifies that executorID is still owned by accountID
// and active (not disabled or deleted) and resolves its credential for an in-flight
// ExternalExecutionCapture WITHOUT mutating or rejecting the captured resolved_origin.
// When authKind == AuthNone, no SecretStore read is performed.
func (s *Store) OpenCredentialForCapture(accountID, executorID string, authKind externalexec.AuthKind) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return "", grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if !found {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if rec.Status != externalexec.StatusActive {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	}
	switch authKind {
	case externalexec.AuthNone:
		return "", nil
	case externalexec.AuthBearerToken:
		if rec.AuthKind != externalexec.AuthBearerToken || !rec.HasCredential {
			return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
		}
		secret, ok, readErr := s.readExecutorSecretLocked(rec.ExecutorID)
		if readErr != nil {
			return "", grpcerr.WrapWithReasonCode(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING,
				readErr,
				grpcerr.ReasonOptions{Message: "external executor credential custody unavailable"},
			)
		}
		if !ok || strings.TrimSpace(secret) == "" {
			return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
		}
		return secret, nil
	default:
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.r041
// BeginJobOutbound linearizes one outbound handoff against ExternalExecutor mutations
// under the store lock. The handoff callback must be fast and must not re-enter Store.
func (s *Store) BeginJobOutbound(
	ctx context.Context,
	accountID, executorID string,
	expectedGeneration uint64,
	handoff func() error,
) error {
	if s == nil || handoff == nil {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if ctx == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.checkExecutionAccessLocked(accountID, executorID, expectedGeneration); err != nil {
		return err
	}
	return handoff()
}

// CaptureJobCredential seals the executor's current Bearer token under a job-scoped
// custody reference for async ScenarioJob recovery. For auth_kind == NONE, no
// SecretStore write is performed and an empty reference is returned.
func (s *Store) CaptureJobCredential(accountID, executorID, jobID string) (ExecutorRecord, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, err := s.checkExecutionAccessLocked(accountID, executorID, 0)
	if err != nil {
		return ExecutorRecord{}, "", err
	}
	if rec.AuthKind == externalexec.AuthNone {
		return rec, "", nil
	}
	ref, err := jobCredentialRefForJob(jobID)
	if err != nil {
		return ExecutorRecord{}, "", grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID, err, grpcerr.ReasonOptions{})
	}
	secret, ok, readErr := s.readExecutorSecretLocked(rec.ExecutorID)
	if readErr != nil || !ok || strings.TrimSpace(secret) == "" {
		return ExecutorRecord{}, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
	}
	if err := s.secretStore.WriteSecret(ref, secret); err != nil {
		return ExecutorRecord{}, "", grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING, err, grpcerr.ReasonOptions{})
	}
	return rec, ref, nil
}

// OpenJobCredential opens one sealed per-job credential after verifying the executor
// is still owned by accountID and active (never falling back to the current secret).
func (s *Store) OpenJobCredential(accountID, executorID, jobID, credentialRef string, authKind externalexec.AuthKind) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return "", grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if !found {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if rec.Status != externalexec.StatusActive {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	}
	if authKind == externalexec.AuthNone {
		return "", nil
	}
	if authKind != externalexec.AuthBearerToken {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	expectedRef, err := jobCredentialRefForJob(jobID)
	if err != nil || strings.TrimSpace(credentialRef) != expectedRef {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	secret, ok, readErr := s.secretStore.ReadSecret(expectedRef)
	if readErr != nil || !ok || strings.TrimSpace(secret) == "" {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
	}
	return secret, nil
}

// ReleaseJobCredential deletes a sealed per-job credential once the job reaches terminal state.
func (s *Store) ReleaseJobCredential(jobID, credentialRef string) error {
	if strings.TrimSpace(credentialRef) == "" {
		return nil
	}
	expectedRef, err := jobCredentialRefForJob(jobID)
	if err != nil || strings.TrimSpace(credentialRef) != expectedRef {
		return fmt.Errorf("release external job credential: invalid reference")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.secretStore.DeleteSecret(expectedRef)
}

// ReconcileStartup removes delete_pending residuals, deletes orphaned targets,
// and synchronizes has_credential flags against SecretStore.
func (s *Store) ReconcileStartup() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.requireStateDirLocked(); err != nil {
		return err
	}
	records, err := s.loadExecutorsLocked()
	if err != nil {
		return fmt.Errorf("reconcile external executors: %w", err)
	}
	dirty := false
	liveExecutors := make(map[string]string, len(records))
	liveExecGen := make(map[string]uint64, len(records))
	filtered := make([]ExecutorRecord, 0, len(records))
	for _, r := range records {
		if r.DeletePending {
			if r.HasCredential || r.AuthKind == externalexec.AuthBearerToken {
				_ = s.deleteExecutorSecretLocked(r.ExecutorID)
			}
			dirty = true
			continue
		}
		if r.AuthKind == externalexec.AuthNone && r.HasCredential {
			r.HasCredential = false
			dirty = true
		} else if r.AuthKind == externalexec.AuthBearerToken && r.HasCredential {
			secret, ok, readErr := s.readExecutorSecretLocked(r.ExecutorID)
			if readErr != nil {
				return fmt.Errorf("reconcile external executor credential %q: %w", r.ExecutorID, readErr)
			}
			if !ok || strings.TrimSpace(secret) == "" {
				r.HasCredential = false
				dirty = true
			}
		}
		liveExecutors[r.ExecutorID] = r.OwnerAccountID
		liveExecGen[r.ExecutorID] = r.Generation
		filtered = append(filtered, r)
	}
	if dirty {
		if err := s.persistExecutorsLocked(filtered); err != nil {
			return fmt.Errorf("reconcile external executors persist: %w", err)
		}
	}

	targets, err := s.loadTargetsLocked()
	if err != nil {
		return fmt.Errorf("reconcile external targets: %w", err)
	}
	liveTargets := make([]TargetRecord, 0, len(targets))
	targetsDirty := false
	for _, t := range targets {
		if owner, ok := liveExecutors[t.ExecutorID]; !ok || owner != t.OwnerAccountID {
			targetsDirty = true
			continue
		}
		liveTargets = append(liveTargets, t)
	}
	if targetsDirty {
		if err := s.persistTargetsLocked(liveTargets); err != nil {
			return fmt.Errorf("reconcile external targets persist: %w", err)
		}
	}

	snapshots, err := s.loadOllamaSnapshotsLocked()
	if err != nil {
		return fmt.Errorf("reconcile ollama snapshots: %w", err)
	}
	liveSnapshots := make([]externalexec.OllamaModelSnapshot, 0, len(snapshots))
	snapshotsDirty := false
	for _, snap := range snapshots {
		if snap.SchemaVersion != externalexec.OllamaModelSnapshotVersion {
			snapshotsDirty = true
			continue
		}
		gen, ok := liveExecGen[snap.ExecutorID]
		if !ok || gen == 0 || snap.ExecutorGeneration == 0 || snap.ExecutorGeneration != gen {
			snapshotsDirty = true
			continue
		}
		liveSnapshots = append(liveSnapshots, snap)
	}
	if snapshotsDirty {
		if err := s.persistOllamaSnapshotsLocked(liveSnapshots); err != nil {
			return fmt.Errorf("reconcile ollama snapshots persist: %w", err)
		}
	}
	return nil
}

// Compile-time check that *Store satisfies externalexec.OllamaSnapshotStore.
var _ externalexec.OllamaSnapshotStore = (*Store)(nil)

// SaveAccountOllamaSnapshots is the single generation-guarded writer for
// persisted Ollama model snapshots. It verifies account ownership, Ollama
// adapter kind, valid SchemaVersion, and exact non-zero ExecutorGeneration so
// an in-flight pre-edit discovery NEVER overwrites a newer endpoint generation.
func (s *Store) SaveAccountOllamaSnapshots(
	accountID string,
	executorID string,
	expectedGeneration uint64,
	snapshots []externalexec.OllamaModelSnapshot,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return err
	}
	if !found || rec.AdapterKind != externalexec.AdapterOllama {
		return ErrExecutorNotFound
	}
	if expectedGeneration == 0 || rec.Generation == 0 || rec.Generation != expectedGeneration {
		return ErrStaleExecutorGeneration
	}
	scoped := make([]externalexec.OllamaModelSnapshot, 0, len(snapshots))
	for _, snap := range snapshots {
		if snap.SchemaVersion != 0 && snap.SchemaVersion != externalexec.OllamaModelSnapshotVersion {
			return fmt.Errorf("%w: %d", ErrUnsupportedOllamaSnapshotSchema, snap.SchemaVersion)
		}
		cp := snap.Clone()
		cp.SchemaVersion = externalexec.OllamaModelSnapshotVersion
		cp.ExecutorID = rec.ExecutorID
		cp.ExecutorGeneration = rec.Generation
		scoped = append(scoped, cp)
	}
	return s.upsertOllamaSnapshotsLocked(scoped)
}

// EnrichAccountOllamaSnapshot merges an execution-time embedding observation
// (which lacks full /api/show discovery metadata) into an existing
// same-generation snapshot ONLY when Digest matches and ObservedAt is monotonic.
// It never replaces a different digest or fabricates a discovery snapshot.
func (s *Store) EnrichAccountOllamaSnapshot(
	accountID string,
	executorID string,
	expectedGeneration uint64,
	observation externalexec.OllamaModelSnapshot,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return err
	}
	if !found || rec.AdapterKind != externalexec.AdapterOllama {
		return ErrExecutorNotFound
	}
	if expectedGeneration == 0 || rec.Generation == 0 || rec.Generation != expectedGeneration {
		return ErrStaleExecutorGeneration
	}
	if observation.SchemaVersion != 0 && observation.SchemaVersion != externalexec.OllamaModelSnapshotVersion {
		return fmt.Errorf("%w: %d", ErrUnsupportedOllamaSnapshotSchema, observation.SchemaVersion)
	}
	cp := observation.Clone()
	cp.SchemaVersion = externalexec.OllamaModelSnapshotVersion
	cp.ExecutorID = rec.ExecutorID
	cp.ExecutorGeneration = rec.Generation
	return s.enrichOllamaSnapshotLocked(cp)
}

// GetOllamaSnapshot reads one persisted versioned Ollama model snapshot strictly
// from local disk without making any outbound network calls.
func (s *Store) GetOllamaSnapshot(executorID, modelName string) (externalexec.OllamaModelSnapshot, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getOllamaSnapshotLocked(executorID, modelName)
}

// GetAccountOllamaSnapshot verifies account ownership of executorID (AdapterOllama)
// and reads one persisted versioned (digest, embedding_length) snapshot strictly
// from local state without making any outbound network calls (D-08 / K-MEM-004).
func (s *Store) GetAccountOllamaSnapshot(accountID, executorID, modelName string) (externalexec.OllamaModelSnapshot, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return externalexec.OllamaModelSnapshot{}, false, err
	}
	if !found || rec.AdapterKind != externalexec.AdapterOllama || rec.Generation == 0 {
		return externalexec.OllamaModelSnapshot{}, false, nil
	}
	return s.getOllamaSnapshotForGenerationLocked(rec.ExecutorID, rec.Generation, modelName)
}

// CheckExecutionAccessAndOllamaSnapshot atomically verifies execution access
// (account ownership, active status, credential presence, Ollama adapter kind)
// and reads the matching persisted OllamaModelSnapshot under ONE store lock,
// guaranteeing snapshot.ExecutorGeneration == executor.Generation with zero
// cross-generation race window and zero outbound network calls.
func (s *Store) CheckExecutionAccessAndOllamaSnapshot(
	accountID string,
	executorID string,
	modelName string,
) (ExecutorRecord, externalexec.OllamaModelSnapshot, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, err := s.checkExecutionAccessLocked(accountID, executorID, 0)
	if err != nil {
		return ExecutorRecord{}, externalexec.OllamaModelSnapshot{}, false, err
	}
	if rec.AdapterKind != externalexec.AdapterOllama {
		return ExecutorRecord{}, externalexec.OllamaModelSnapshot{}, false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if rec.Generation == 0 {
		return rec, externalexec.OllamaModelSnapshot{}, false, nil
	}
	snap, found, err := s.getOllamaSnapshotForGenerationLocked(rec.ExecutorID, rec.Generation, modelName)
	if err != nil {
		return ExecutorRecord{}, externalexec.OllamaModelSnapshot{}, false, err
	}
	if !found || snap.ExecutorGeneration == 0 || snap.ExecutorGeneration != rec.Generation {
		return rec, externalexec.OllamaModelSnapshot{}, false, nil
	}
	return rec, snap, true, nil
}

// ListAccountOllamaSnapshots returns all persisted versioned snapshots for an
// account-owned Ollama executor without making any outbound calls.
func (s *Store) ListAccountOllamaSnapshots(accountID, executorID string) ([]externalexec.OllamaModelSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return nil, err
	}
	if !found || rec.AdapterKind != externalexec.AdapterOllama || rec.Generation == 0 {
		return nil, nil
	}
	all, err := s.loadOllamaSnapshotsLocked()
	if err != nil {
		return nil, err
	}
	out := make([]externalexec.OllamaModelSnapshot, 0)
	for _, snap := range all {
		if snap.SchemaVersion != externalexec.OllamaModelSnapshotVersion || snap.ExecutorID != rec.ExecutorID {
			continue
		}
		if snap.ExecutorGeneration == 0 || snap.ExecutorGeneration != rec.Generation {
			continue
		}
		out = append(out, snap.Clone())
	}
	return out, nil
}

// DeleteOllamaSnapshotsForExecutor removes all persisted Ollama snapshots for executorID.
func (s *Store) DeleteOllamaSnapshotsForExecutor(executorID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.deleteOllamaSnapshotsForExecutorLocked(executorID)
}

// --- internal helpers (caller holds s.mu) ---

func (s *Store) checkExecutionAccessLocked(accountID, executorID string, expectedGeneration uint64) (ExecutorRecord, error) {
	rec, found, err := s.getExecutorLocked(accountID, executorID)
	if err != nil {
		return ExecutorRecord{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if !found {
		return ExecutorRecord{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if rec.Status != externalexec.StatusActive {
		return ExecutorRecord{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	}
	if expectedGeneration > 0 && rec.Generation != expectedGeneration {
		return ExecutorRecord{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	if rec.AuthKind == externalexec.AuthBearerToken && !rec.HasCredential {
		return ExecutorRecord{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
	}
	return rec, nil
}

func (s *Store) getExecutorLocked(accountID, executorID string) (ExecutorRecord, bool, error) {
	if err := s.requireStateDirLocked(); err != nil {
		return ExecutorRecord{}, false, err
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return ExecutorRecord{}, false, nil
	}
	sanitizedID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return ExecutorRecord{}, false, nil
	}
	records, err := s.loadExecutorsLocked()
	if err != nil {
		return ExecutorRecord{}, false, err
	}
	for _, r := range records {
		if r.ExecutorID == sanitizedID && !r.DeletePending && r.OwnerAccountID == accountID {
			return r.Clone(), true, nil
		}
	}
	return ExecutorRecord{}, false, nil
}

func (s *Store) getTargetLocked(accountID, executorID, targetID string) (TargetRecord, bool, error) {
	if err := s.requireStateDirLocked(); err != nil {
		return TargetRecord{}, false, err
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return TargetRecord{}, false, nil
	}
	sanitizedExecID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return TargetRecord{}, false, nil
	}
	sanitizedTargetID, err := sanitizeResourceID("target_id", targetID)
	if err != nil {
		return TargetRecord{}, false, nil
	}
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return TargetRecord{}, false, err
	}
	for _, t := range targets {
		if t.TargetID == sanitizedTargetID && t.ExecutorID == sanitizedExecID && t.OwnerAccountID == accountID {
			return t.Clone(), true, nil
		}
	}
	return TargetRecord{}, false, nil
}

func (s *Store) deleteTargetsForExecutorLocked(accountID, executorID string) error {
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return err
	}
	filtered := make([]TargetRecord, 0, len(targets))
	changed := false
	for _, t := range targets {
		if t.OwnerAccountID == accountID && t.ExecutorID == executorID {
			changed = true
			continue
		}
		filtered = append(filtered, t)
	}
	if !changed {
		return nil
	}
	return s.persistTargetsLocked(filtered)
}

func (s *Store) requireStateDirLocked() error {
	if s == nil || strings.TrimSpace(s.stateDir) == "" {
		return ErrStateRootRequired
	}
	return nil
}

func (s *Store) loadExecutorsLocked() ([]ExecutorRecord, error) {
	data, err := os.ReadFile(s.executorsPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read executors registry: %w", err)
	}
	if len(bytes.TrimSpace(data)) == 0 {
		slog.Warn("external executor registry file is whitespace-only; treating as empty store", "path", s.executorsPath)
		return nil, nil
	}
	var records []ExecutorRecord
	if err := json.Unmarshal(data, &records); err != nil {
		return nil, fmt.Errorf("parse executors registry: %w", err)
	}
	return records, nil
}

func (s *Store) persistExecutorsLocked(records []ExecutorRecord) error {
	data, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal executors registry: %w", err)
	}
	data = append(data, '\n')
	return atomicWriteFile(s.executorsPath, data, 0o600)
}

func (s *Store) loadTargetsLocked() ([]TargetRecord, error) {
	data, err := os.ReadFile(s.targetsPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read targets registry: %w", err)
	}
	if len(bytes.TrimSpace(data)) == 0 {
		slog.Warn("external target registry file is whitespace-only; treating as empty store", "path", s.targetsPath)
		return nil, nil
	}
	var records []TargetRecord
	if err := json.Unmarshal(data, &records); err != nil {
		return nil, fmt.Errorf("parse targets registry: %w", err)
	}
	return records, nil
}

func (s *Store) persistTargetsLocked(records []TargetRecord) error {
	data, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal targets registry: %w", err)
	}
	data = append(data, '\n')
	return atomicWriteFile(s.targetsPath, data, 0o600)
}

func (s *Store) upsertOllamaSnapshotsLocked(incoming []externalexec.OllamaModelSnapshot) error {
	if err := s.requireStateDirLocked(); err != nil {
		return err
	}
	if len(incoming) == 0 {
		return nil
	}
	records, err := s.loadOllamaSnapshotsLocked()
	if err != nil {
		return fmt.Errorf("upsert ollama snapshots: %w", err)
	}
	changed := false
	for _, raw := range incoming {
		execID, idErr := sanitizeResourceID("executor_id", raw.ExecutorID)
		if idErr != nil {
			continue
		}
		if raw.ExecutorGeneration == 0 {
			continue
		}
		modelName := strings.TrimSpace(raw.ModelName)
		canonical := externalexec.CanonicalOllamaModelName(modelName)
		digest := strings.TrimSpace(raw.Digest)
		if canonical == "" || digest == "" {
			continue
		}
		snap := raw.Clone()
		snap.SchemaVersion = externalexec.OllamaModelSnapshotVersion
		snap.ExecutorID = execID
		snap.ModelName = modelName
		snap.Digest = digest
		if snap.ObservedAt.IsZero() {
			snap.ObservedAt = s.now().UTC()
		} else {
			snap.ObservedAt = snap.ObservedAt.UTC()
		}

		replaced := false
		for i := range records {
			if records[i].ExecutorID == execID && externalexec.CanonicalOllamaModelName(records[i].ModelName) == canonical {
				existing := records[i]
				if existing.ExecutorGeneration > snap.ExecutorGeneration {
					// Never regress from a newer executor generation to an older one.
					replaced = true
					break
				}
				if existing.ExecutorGeneration == snap.ExecutorGeneration {
					// Monotonic ObservedAt ordering within the same executor generation:
					// a late older observation must never regress a newer snapshot.
					if !existing.ObservedAt.IsZero() && snap.ObservedAt.Before(existing.ObservedAt) {
						replaced = true
						break
					}
					if existing.Digest == snap.Digest {
						if snap.EmbeddingLength == 0 && existing.EmbeddingLength > 0 {
							snap.EmbeddingLength = existing.EmbeddingLength
						}
						if snap.ContextLength == 0 && existing.ContextLength > 0 {
							snap.ContextLength = existing.ContextLength
						}
						if len(snap.CapabilityContracts) == 0 && len(existing.CapabilityContracts) > 0 {
							snap.CapabilityContracts = append([]string(nil), existing.CapabilityContracts...)
						}
					}
				}
				records[i] = snap
				replaced = true
				changed = true
				break
			}
		}
		if !replaced {
			records = append(records, snap)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return s.persistOllamaSnapshotsLocked(records)
}

func (s *Store) enrichOllamaSnapshotLocked(raw externalexec.OllamaModelSnapshot) error {
	if err := s.requireStateDirLocked(); err != nil {
		return err
	}
	execID, idErr := sanitizeResourceID("executor_id", raw.ExecutorID)
	if idErr != nil || raw.ExecutorGeneration == 0 {
		return nil
	}
	modelName := strings.TrimSpace(raw.ModelName)
	canonical := externalexec.CanonicalOllamaModelName(modelName)
	digest := strings.TrimSpace(raw.Digest)
	if canonical == "" || digest == "" {
		return nil
	}
	observedAt := raw.ObservedAt.UTC()
	if raw.ObservedAt.IsZero() {
		observedAt = s.now().UTC()
	}
	records, err := s.loadOllamaSnapshotsLocked()
	if err != nil {
		return fmt.Errorf("enrich ollama snapshot: %w", err)
	}
	changed := false
	for i := range records {
		if records[i].ExecutorID != execID || externalexec.CanonicalOllamaModelName(records[i].ModelName) != canonical {
			continue
		}
		if records[i].ExecutorGeneration != raw.ExecutorGeneration {
			return nil
		}
		// Execution-time observations lack full /api/show discovery metadata and
		// may ONLY enrich missing EmbeddingLength / CapabilityContracts when
		// Digest matches. Discovery exclusively owns model identity and
		// ObservedAt ordering, so enrichment NEVER advances ObservedAt.
		if records[i].Digest != digest {
			return nil
		}
		if !records[i].ObservedAt.IsZero() && observedAt.Before(records[i].ObservedAt) {
			return nil
		}
		if records[i].EmbeddingLength == 0 && raw.EmbeddingLength > 0 {
			records[i].EmbeddingLength = raw.EmbeddingLength
			changed = true
		}
		for _, c := range raw.CapabilityContracts {
			c = strings.TrimSpace(c)
			if c == "" {
				continue
			}
			present := false
			for _, existing := range records[i].CapabilityContracts {
				if existing == c {
					present = true
					break
				}
			}
			if !present {
				records[i].CapabilityContracts = append(records[i].CapabilityContracts, c)
				changed = true
			}
		}
		break
	}
	if !changed {
		return nil
	}
	return s.persistOllamaSnapshotsLocked(records)
}

func (s *Store) executorGenerationLocked(executorID string) (uint64, bool, error) {
	sanitizedID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return 0, false, nil
	}
	records, err := s.loadExecutorsLocked()
	if err != nil {
		return 0, false, err
	}
	for _, r := range records {
		if r.ExecutorID == sanitizedID && !r.DeletePending {
			return r.Generation, true, nil
		}
	}
	return 0, false, nil
}

func (s *Store) getOllamaSnapshotLocked(executorID, modelName string) (externalexec.OllamaModelSnapshot, bool, error) {
	if err := s.requireStateDirLocked(); err != nil {
		return externalexec.OllamaModelSnapshot{}, false, err
	}
	sanitizedExecID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return externalexec.OllamaModelSnapshot{}, false, nil
	}
	currentGen, hasExec, err := s.executorGenerationLocked(sanitizedExecID)
	if err != nil {
		return externalexec.OllamaModelSnapshot{}, false, err
	}
	if !hasExec || currentGen == 0 {
		return externalexec.OllamaModelSnapshot{}, false, nil
	}
	return s.getOllamaSnapshotForGenerationLocked(sanitizedExecID, currentGen, modelName)
}

func (s *Store) getOllamaSnapshotForGenerationLocked(
	sanitizedExecID string,
	expectedGeneration uint64,
	modelName string,
) (externalexec.OllamaModelSnapshot, bool, error) {
	if err := s.requireStateDirLocked(); err != nil {
		return externalexec.OllamaModelSnapshot{}, false, err
	}
	if expectedGeneration == 0 {
		return externalexec.OllamaModelSnapshot{}, false, nil
	}
	reqTrim := strings.TrimSpace(modelName)
	reqCanonical := externalexec.CanonicalOllamaModelName(reqTrim)
	if reqCanonical == "" {
		return externalexec.OllamaModelSnapshot{}, false, nil
	}
	records, err := s.loadOllamaSnapshotsLocked()
	if err != nil {
		return externalexec.OllamaModelSnapshot{}, false, err
	}
	var canonicalMatch *externalexec.OllamaModelSnapshot
	for i := range records {
		rec := records[i]
		if rec.SchemaVersion != externalexec.OllamaModelSnapshotVersion || rec.ExecutorID != sanitizedExecID {
			continue
		}
		if rec.ExecutorGeneration == 0 || rec.ExecutorGeneration != expectedGeneration {
			continue
		}
		if strings.TrimSpace(rec.ModelName) == reqTrim {
			return rec.Clone(), true, nil
		}
		if canonicalMatch == nil && externalexec.CanonicalOllamaModelName(rec.ModelName) == reqCanonical {
			cp := rec.Clone()
			canonicalMatch = &cp
		}
	}
	if canonicalMatch != nil {
		return *canonicalMatch, true, nil
	}
	return externalexec.OllamaModelSnapshot{}, false, nil
}

func (s *Store) deleteOllamaSnapshotsForExecutorLocked(executorID string) error {
	if err := s.requireStateDirLocked(); err != nil {
		return err
	}
	sanitizedExecID, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return nil
	}
	records, err := s.loadOllamaSnapshotsLocked()
	if err != nil {
		return err
	}
	filtered := make([]externalexec.OllamaModelSnapshot, 0, len(records))
	changed := false
	for _, r := range records {
		if r.ExecutorID == sanitizedExecID {
			changed = true
			continue
		}
		filtered = append(filtered, r)
	}
	if !changed {
		return nil
	}
	return s.persistOllamaSnapshotsLocked(filtered)
}

func (s *Store) loadOllamaSnapshotsLocked() ([]externalexec.OllamaModelSnapshot, error) {
	data, err := os.ReadFile(s.ollamaSnapshotsPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read ollama snapshots: %w", err)
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, nil
	}
	var records []externalexec.OllamaModelSnapshot
	if err := json.Unmarshal(data, &records); err != nil {
		return nil, fmt.Errorf("parse ollama snapshots: %w", err)
	}
	return records, nil
}

func (s *Store) persistOllamaSnapshotsLocked(records []externalexec.OllamaModelSnapshot) error {
	data, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal ollama snapshots: %w", err)
	}
	data = append(data, '\n')
	return atomicWriteFile(s.ollamaSnapshotsPath, data, 0o600)
}

func (s *Store) writeExecutorSecretLocked(executorID string, token string) error {
	key, err := executorSecretKey(executorID)
	if err != nil {
		return err
	}
	return s.secretStore.WriteSecret(key, token)
}

func (s *Store) readExecutorSecretLocked(executorID string) (string, bool, error) {
	key, err := executorSecretKey(executorID)
	if err != nil {
		return "", false, err
	}
	return s.secretStore.ReadSecret(key)
}

func (s *Store) deleteExecutorSecretLocked(executorID string) error {
	key, err := executorSecretKey(executorID)
	if err != nil {
		return err
	}
	return s.secretStore.DeleteSecret(key)
}

func executorSecretKey(executorID string) (string, error) {
	sanitized, err := sanitizeResourceID("executor_id", executorID)
	if err != nil {
		return "", err
	}
	return executorSecretPrefix + sanitized, nil
}

func jobCredentialRefForJob(jobID string) (string, error) {
	sanitized, err := sanitizeResourceID("job_id", jobID)
	if err != nil {
		return "", err
	}
	return jobCredentialPrefix + sanitized, nil
}

func sanitizeResourceID(field, id string) (string, error) {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return "", fmt.Errorf("%s is required", field)
	}
	if trimmed == "." || trimmed == ".." {
		return "", fmt.Errorf("%s %q is not allowed", field, trimmed)
	}
	if trimmed != filepath.Base(trimmed) || strings.ContainsAny(trimmed, "/\\\r\n\t") {
		return "", fmt.Errorf("%s %q contains invalid characters", field, trimmed)
	}
	if strings.HasPrefix(trimmed, jobCredentialPrefix) {
		return "", fmt.Errorf("%s uses reserved custody prefix", field)
	}
	return trimmed, nil
}

// atomicWriteFile writes content atomically: temp -> fsync -> rename -> fsync parent dir.
func atomicWriteFile(path string, content []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create directory: %w", err)
	}

	tmpPath := path + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	if _, err := f.Write(content); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("fsync temp file: %w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename temp file: %w", err)
	}
	d, err := os.Open(dir)
	if err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}
