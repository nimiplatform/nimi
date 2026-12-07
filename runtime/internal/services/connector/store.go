package connector

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/oklog/ulid/v2"
)

const (
	registryFileName                   = "connector-registry.json"
	scenarioJobCredentialCustodyPrefix = "scenario-job-credential-"
)

var errConnectorLimitExceeded = errors.New("connector limit exceeded")

func countsTowardManagedConnectorLimit(record ConnectorRecord) bool {
	if record.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED {
		return false
	}
	if record.OwnerType == runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER {
		return true
	}
	return record.OwnerType == runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM && record.OwnerID == "machine"
}

// ConnectorRecord is the persistent representation of a connector.
type ConnectorRecord struct {
	ConnectorID         string                       `json:"connector_id"`
	Kind                runtimev1.ConnectorKind      `json:"kind"`
	OwnerType           runtimev1.ConnectorOwnerType `json:"owner_type"`
	OwnerID             string                       `json:"owner_id"`
	Provider            string                       `json:"provider"`
	Endpoint            string                       `json:"endpoint"`
	Label               string                       `json:"label"`
	Status              runtimev1.ConnectorStatus    `json:"status"`
	HasCredential       bool                         `json:"has_credential"`
	AuthKind            runtimev1.ConnectorAuthKind  `json:"auth_kind,omitempty"`
	ProviderAuthProfile string                       `json:"provider_auth_profile,omitempty"`
	CreatedAt           int64                        `json:"created_at"`
	UpdatedAt           int64                        `json:"updated_at"`
	DeletePending       bool                         `json:"delete_pending,omitempty"`
	CredentialRevision  string                       `json:"credential_revision,omitempty"`
	LastCheck           *ConnectionCheck             `json:"last_check,omitempty"`
	// OAuthRegistration is the non-secret projection of a managed OAuth
	// registration; tokens stay only in sealed custody.
	OAuthRegistration    *OAuthRegistration        `json:"oauth_registration,omitempty"`
	CredentialCustodyRef string                    `json:"-"`
	MediaStorage         *ossmedia.Config          `json:"media_storage,omitempty"`
	SVGAuthor            *SVGAuthorConfig          `json:"svg_author,omitempty"`
	AzureDeployments     *AzureDeploymentsConfig   `json:"azure_deployments,omitempty"`
	BedrockInvocations   *BedrockInvocationsConfig `json:"bedrock_invocations,omitempty"`
}

// ConnectorMutations describes mutable fields for Update.
type ConnectorMutations struct {
	ReplaceBedrockInvocations bool
	BedrockInvocations        *BedrockInvocationsConfig
	ReplaceAzureDeployments   bool
	AzureDeployments          *AzureDeploymentsConfig
	ReplaceSVGAuthor          bool
	SVGAuthor                 *SVGAuthorConfig
	ReplaceMediaStorage       bool
	MediaStorage              *ossmedia.Credentials
	Label                     *string
	Endpoint                  *string
	SecretPayload             *string
	Status                    *runtimev1.ConnectorStatus
	AuthKind                  *runtimev1.ConnectorAuthKind
	ProviderAuthProfile       *string
	// SealedCredential derives the replacement sealed payload from the current
	// one under the store lock, for credentials bound to their registration.
	SealedCredential func(existing string) (string, *OAuthRegistration, error)
}

// OAuthRegistration identifies a managed OAuth registration without secrets.
type OAuthRegistration struct {
	ClientID     string `json:"client_id"`
	AccountLabel string `json:"account_label,omitempty"`
}

// @nimi-authority: definition.nimi.runtime.ai-provider.connector-plane
// ConnectorStore manages connector records and credentials on disk.
type ConnectorStore struct {
	mu               sync.Mutex
	registryPath     string
	secretStore      SecretStore
	ephemeralCustody map[string][]byte

	chatGPTPlanRenewer  ChatGPTPlanTokenRenewer
	chatGPTPlanLocks    chatGPTPlanRefreshLocks
	chatGPTPlanBackoff  chatGPTPlanRenewalBackoff
	accountAvailability AccountModelAvailability
	clock               func() time.Time
}

// StoreOption configures optional Connector custody collaborators.
type StoreOption func(*ConnectorStore)

// WithChatGPTPlanRenewer binds the exact SIWC renewal exchange. Without it,
// renewal fails closed and a still-valid access token remains usable.
func WithChatGPTPlanRenewer(renewer ChatGPTPlanTokenRenewer) StoreOption {
	return func(store *ConnectorStore) { store.chatGPTPlanRenewer = renewer }
}

// WithClock replaces the wall clock for deterministic custody tests.
func WithClock(clock func() time.Time) StoreOption {
	return func(store *ConnectorStore) { store.clock = clock }
}

// NewConnectorStore creates a store rooted at basePath.
func NewConnectorStore(basePath string) *ConnectorStore {
	return newConnectorStore(basePath, newUnavailableSecretStore())
}

// NewConnectorStoreWithSecretStore binds Runtime-service-owned credential
// custody. Production callers must inject a protected service-principal store;
// the default constructor intentionally fails closed for credential access.
func NewConnectorStoreWithSecretStore(basePath string, secretStore SecretStore, options ...StoreOption) *ConnectorStore {
	if secretStore == nil {
		secretStore = newUnavailableSecretStore()
	}
	return newConnectorStore(basePath, secretStore, options...)
}

func newConnectorStore(basePath string, secretStore SecretStore, options ...StoreOption) *ConnectorStore {
	store := &ConnectorStore{
		registryPath:     filepath.Join(basePath, registryFileName),
		secretStore:      secretStore,
		ephemeralCustody: make(map[string][]byte),
	}
	for _, option := range options {
		if option != nil {
			option(store)
		}
	}
	return store
}

func (s *ConnectorStore) now() time.Time {
	if s.clock != nil {
		return s.clock()
	}
	return time.Now()
}

// ResolveBasePath returns the default connector store base path.
func ResolveBasePath() string {
	if raw := strings.TrimSpace(os.Getenv("NIMI_RUNTIME_CONNECTOR_STORE_PATH")); raw != "" {
		return raw
	}
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return ""
	}
	return filepath.Join(home, ".nimi", "runtime", "connectors")
}

// Load returns all non-delete-pending connector records.
func (s *ConnectorStore) Load() ([]ConnectorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.loadRegistryLocked()
	if err != nil {
		return nil, err
	}
	result := make([]ConnectorRecord, 0, len(all))
	for _, r := range all {
		if !r.DeletePending {
			result = append(result, r)
		}
	}
	return result, nil
}

// Get returns a single connector by ID.
func (s *ConnectorStore) Get(connectorID string) (ConnectorRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	records, err := s.loadRegistryLocked()
	if err != nil {
		return ConnectorRecord{}, false, err
	}
	for _, r := range records {
		if r.ConnectorID == connectorID && !r.DeletePending {
			return r, true, nil
		}
	}
	return ConnectorRecord{}, false, nil
}

// Create persists a new connector record and its credential secret payload.
func (s *ConnectorStore) Create(record ConnectorRecord, secretPayload string) (ConnectorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.createLocked(record, secretPayload, 0)
}

// CreateWithOwnerLimit persists a new connector while enforcing a per-owner managed-connector limit.
func (s *ConnectorStore) CreateWithOwnerLimit(record ConnectorRecord, secretPayload string, maxManagedPerOwner int) (ConnectorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.createLocked(record, secretPayload, maxManagedPerOwner)
}

func normalizeAuthKind(kind runtimev1.ConnectorAuthKind) runtimev1.ConnectorAuthKind {
	if kind == runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_UNSPECIFIED {
		return runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY
	}
	return kind
}

func (s *ConnectorStore) createLocked(record ConnectorRecord, secretPayload string, maxManagedPerOwner int) (ConnectorRecord, error) {
	if record.ConnectorID == "" {
		record.ConnectorID = ulid.Make().String()
	} else if _, err := sanitizeConnectorID(record.ConnectorID); err != nil {
		return ConnectorRecord{}, fmt.Errorf("invalid connector id: %w", err)
	}
	if strings.HasPrefix(record.ConnectorID, scenarioJobCredentialCustodyPrefix) {
		return ConnectorRecord{}, fmt.Errorf("invalid connector id: prefix %q is reserved for Runtime credential custody", scenarioJobCredentialCustodyPrefix)
	}
	now := time.Now().UnixMilli()
	if record.CreatedAt == 0 {
		record.CreatedAt = now
	}
	if record.UpdatedAt == 0 {
		record.UpdatedAt = now
	}
	record.AuthKind = normalizeAuthKind(record.AuthKind)

	records, err := s.loadRegistryLocked()
	if err != nil {
		return ConnectorRecord{}, fmt.Errorf("load registry: %w", err)
	}

	for _, r := range records {
		if r.ConnectorID == record.ConnectorID {
			return ConnectorRecord{}, fmt.Errorf("connector %q already exists", record.ConnectorID)
		}
	}
	if maxManagedPerOwner > 0 &&
		countsTowardManagedConnectorLimit(record) {
		managedCount := 0
		for _, r := range records {
			if r.DeletePending || !countsTowardManagedConnectorLimit(r) ||
				r.OwnerID != record.OwnerID {
				continue
			}
			managedCount++
		}
		if managedCount >= maxManagedPerOwner {
			return ConnectorRecord{}, errConnectorLimitExceeded
		}
	}

	if secretPayload != "" {
		if err := s.writeSecretPayloadLocked(record.ConnectorID, secretPayload); err != nil {
			return ConnectorRecord{}, fmt.Errorf("write credential: %w", err)
		}
		record.HasCredential = true
	}

	records = append(records, record)
	if err := s.persistRegistryLocked(records); err != nil {
		return ConnectorRecord{}, fmt.Errorf("persist registry: %w", err)
	}
	return record, nil
}

// Update applies mutations to a connector record.
func (s *ConnectorStore) Update(connectorID string, mutations ConnectorMutations) (ConnectorRecord, error) {
	if mutations.SealedCredential != nil {
		// Serialize explicit reauthorization with any in-flight renewal of
		// the same registration so neither overwrites the other's generation.
		unlock := s.chatGPTPlanLocks.lock(strings.TrimSpace(connectorID))
		defer unlock()
	}
	return s.updateRecord(connectorID, mutations)
}

// updateRecord requires the SIWC credential lock when replacing a sealed
// credential. Service callers acquire it before entering the audit writer.
func (s *ConnectorStore) updateRecord(connectorID string, mutations ConnectorMutations) (ConnectorRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	records, err := s.loadRegistryLocked()
	if err != nil {
		return ConnectorRecord{}, fmt.Errorf("load registry: %w", err)
	}

	idx := -1
	for i, r := range records {
		if r.ConnectorID == connectorID && !r.DeletePending {
			idx = i
			break
		}
	}
	if idx == -1 {
		return ConnectorRecord{}, fmt.Errorf("connector %q not found", connectorID)
	}

	rec := &records[idx]
	if mutations.ReplaceAzureDeployments {
		rec.AzureDeployments = CloneAzureDeployments(mutations.AzureDeployments)
	}
	if mutations.ReplaceBedrockInvocations {
		rec.BedrockInvocations = CloneBedrockInvocations(mutations.BedrockInvocations)
	}
	if mutations.ReplaceSVGAuthor {
		rec.SVGAuthor = CloneSVGAuthor(mutations.SVGAuthor)
	}
	// Derive the complete sealed credential under the same store lock as the
	// non-secret projection. Provider-key updates retain existing OSS custody.
	if mutations.ReplaceMediaStorage || mutations.SecretPayload != nil && rec.MediaStorage != nil {
		existing, err := s.readStoredSecretPayloadLocked(connectorID)
		if err != nil {
			return ConnectorRecord{}, fmt.Errorf("read media credential custody: %w", err)
		}
		storage, err := decodeMediaCredential(*rec, existing)
		if err != nil {
			return ConnectorRecord{}, err
		}
		if mutations.ReplaceMediaStorage {
			storage = mutations.MediaStorage
		}
		apiKey := extractAPIKeyFromSecretPayload(existing)
		if mutations.SecretPayload != nil {
			apiKey = *mutations.SecretPayload
		}
		payload, err := encodeMediaCredential(apiKey, storage)
		if err != nil {
			return ConnectorRecord{}, err
		}
		mutations.SecretPayload = &payload
		rec.MediaStorage = nil
		if storage != nil {
			captured := storage.Config
			rec.MediaStorage = &captured
		}
	}
	checkChanged := mutations.SecretPayload != nil || mutations.SealedCredential != nil ||
		(mutations.Endpoint != nil && *mutations.Endpoint != rec.Endpoint) ||
		(mutations.AuthKind != nil && normalizeAuthKind(*mutations.AuthKind) != rec.AuthKind) ||
		(mutations.ProviderAuthProfile != nil && strings.TrimSpace(*mutations.ProviderAuthProfile) != rec.ProviderAuthProfile)

	if mutations.Label != nil {
		rec.Label = *mutations.Label
	}
	if mutations.Endpoint != nil {
		rec.Endpoint = *mutations.Endpoint
	}
	if mutations.Status != nil {
		rec.Status = *mutations.Status
	}
	if mutations.AuthKind != nil {
		rec.AuthKind = normalizeAuthKind(*mutations.AuthKind)
	}
	if mutations.ProviderAuthProfile != nil {
		rec.ProviderAuthProfile = strings.TrimSpace(*mutations.ProviderAuthProfile)
	}
	if mutations.SecretPayload != nil {
		payload := *mutations.SecretPayload
		if payload != "" {
			if err := s.writeSecretPayloadLocked(connectorID, payload); err != nil {
				return ConnectorRecord{}, fmt.Errorf("write credential: %w", err)
			}
			rec.HasCredential = true
		} else {
			_ = s.deleteSecretPayloadLocked(connectorID)
			rec.HasCredential = false
		}
	}
	if mutations.SealedCredential != nil {
		existing, err := s.readStoredSecretPayloadLocked(connectorID)
		if err != nil {
			return ConnectorRecord{}, fmt.Errorf("read credential: %w", err)
		}
		payload, registration, err := mutations.SealedCredential(existing)
		if err != nil {
			return ConnectorRecord{}, err
		}
		if err := s.writeSecretPayloadLocked(connectorID, payload); err != nil {
			return ConnectorRecord{}, fmt.Errorf("write credential: %w", err)
		}
		rec.HasCredential = true
		rec.OAuthRegistration = registration
	}

	if checkChanged {
		rec.CredentialRevision = ulid.Make().String()
		rec.LastCheck = nil
	}
	rec.UpdatedAt = time.Now().UnixMilli()

	if err := s.persistRegistryLocked(records); err != nil {
		return ConnectorRecord{}, fmt.Errorf("persist registry: %w", err)
	}
	if mutations.SealedCredential != nil {
		// An explicit reauthorization replaces the token set; earlier
		// renewal failures no longer defer its first renewal.
		s.chatGPTPlanBackoff.clear(strings.TrimSpace(connectorID))
	}
	return *rec, nil
}

// Delete performs a compensating delete (CONN-080/081).
func (s *ConnectorStore) Delete(connectorID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	records, err := s.loadRegistryLocked()
	if err != nil {
		return fmt.Errorf("load registry: %w", err)
	}

	idx := -1
	for i, r := range records {
		if r.ConnectorID == connectorID {
			idx = i
			break
		}
	}
	if idx == -1 {
		return nil // idempotent
	}

	// Step 1: mark delete_pending and persist
	records[idx].DeletePending = true
	if err := s.persistRegistryLocked(records); err != nil {
		return fmt.Errorf("mark delete_pending: %w", err)
	}

	// Step 2: delete credential secret (missing = ok)
	_ = s.deleteSecretPayloadLocked(connectorID)

	// Step 3: remove from registry and persist
	records = append(records[:idx], records[idx+1:]...)
	if err := s.persistRegistryLocked(records); err != nil {
		return fmt.Errorf("remove registry entry: %w", err)
	}
	return nil
}

// LoadCredential reads the API key for a connector.
func (s *ConnectorStore) LoadCredential(connectorID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	payload, err := s.readSecretPayloadLocked(connectorID)
	if err != nil {
		return "", err
	}
	return extractAPIKeyFromSecretPayload(payload), nil
}

// LoadSecretPayload reads the raw credential payload for a connector.
func (s *ConnectorStore) LoadSecretPayload(connectorID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readSecretPayloadLocked(connectorID)
}

// CaptureRealtimeCredential returns one session-ephemeral Connector record and
// credential snapshot from the same store generation for the owning account.
// Realtime never persists this material and a later Connector update affects
// only a later Open.
func (s *ConnectorStore) CaptureRealtimeCredential(accountID string, connectorID string) (ConnectorRecord, string, error) {
	record, payload, found, err := s.CaptureRealtimeSnapshot(accountID, "", connectorID)
	if err != nil {
		return ConnectorRecord{}, "", err
	}
	if !found {
		return ConnectorRecord{}, "", fmt.Errorf("connector %q has no active Realtime credential", connectorID)
	}
	if IsChatGPTPlanRecord(record) {
		return ConnectorRecord{}, "", fmt.Errorf("connector %q has no Realtime credential route", connectorID)
	}
	if record.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE || !record.HasCredential || strings.TrimSpace(payload) == "" {
		return ConnectorRecord{}, "", fmt.Errorf("connector %q has no active Realtime credential", connectorID)
	}
	return record, payload, nil
}

// CaptureRealtimeSnapshot atomically validates account ownership and provider
// match BEFORE reading the connector's secret payload under a single store
// lock, so an unauthorized caller never probes or triggers secret reads on
// another account's connector.
func (s *ConnectorStore) CaptureRealtimeSnapshot(accountID string, reqProvider string, connectorID string) (ConnectorRecord, string, bool, error) {
	accountID = strings.TrimSpace(accountID)
	reqProvider = strings.TrimSpace(reqProvider)
	s.mu.Lock()
	defer s.mu.Unlock()
	record, found, err := s.getRecordLocked(connectorID)
	if err != nil || !found {
		return ConnectorRecord{}, "", found, err
	}
	provider := strings.TrimSpace(record.Provider)
	if accountID == "" ||
		record.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED ||
		record.OwnerType != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER ||
		record.OwnerID != accountID ||
		(reqProvider != "" && reqProvider != provider) {
		return ConnectorRecord{}, "", false, nil
	}
	if IsChatGPTPlanRecord(record) || record.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE || !record.HasCredential {
		return record, "", true, nil
	}
	payload, err := s.readStoredSecretPayloadLocked(record.ConnectorID)
	if err != nil {
		return record, "", true, err
	}
	return record, payload, true, nil
}

// CaptureCredentialCustody seals the exact current Connector credential under
// a Job-owned opaque reference. Deleting or updating the Connector afterward
// cannot change the credential used by the ScenarioJob being captured.
func (s *ConnectorStore) CaptureCredentialCustody(connectorID string, jobID string) (ConnectorRecord, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, payload, ref, err := s.prepareCredentialCustodyLocked(connectorID, jobID)
	if err != nil {
		return ConnectorRecord{}, "", err
	}
	s.clearEphemeralCredentialCustodyLocked(ref)
	if err := s.writeSecretPayloadLocked(ref, payload); err != nil {
		return ConnectorRecord{}, "", fmt.Errorf("write ScenarioJob credential custody: %w", err)
	}
	return record, ref, nil
}

// CaptureImmediateCredentialCustody retains the exact current Connector
// credential in process-ephemeral memory under a Job-owned opaque reference
// for immediate SYNC/STREAM cloud calls that never resume across restart.
// Deleting or updating the Connector afterward cannot change the credential
// used by the in-flight ScenarioJob, and no per-request secret file is written.
func (s *ConnectorStore) CaptureImmediateCredentialCustody(connectorID string, jobID string) (ConnectorRecord, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, payload, ref, err := s.prepareCredentialCustodyLocked(connectorID, jobID)
	if err != nil {
		return ConnectorRecord{}, "", err
	}
	s.storeEphemeralCredentialCustodyLocked(ref, payload)
	return record, ref, nil
}

func (s *ConnectorStore) prepareCredentialCustodyLocked(connectorID string, jobID string) (ConnectorRecord, string, string, error) {
	record, found, err := s.getRecordLocked(connectorID)
	if err != nil {
		return ConnectorRecord{}, "", "", err
	}
	if found && IsChatGPTPlanRecord(record) {
		// SIWC custody captures only a renewed request-scoped token.
		return ConnectorRecord{}, "", "", fmt.Errorf("connector %q requires ChatGPT plan request credential capture", connectorID)
	}
	if !found || record.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE || !record.HasCredential {
		return ConnectorRecord{}, "", "", fmt.Errorf("connector %q has no credential custody", connectorID)
	}
	payload, err := s.readStoredSecretPayloadLocked(record.ConnectorID)
	if err != nil {
		return ConnectorRecord{}, "", "", fmt.Errorf("read connector credential: %w", err)
	}
	if strings.TrimSpace(payload) == "" {
		return ConnectorRecord{}, "", "", fmt.Errorf("connector %q has no credential custody", connectorID)
	}
	ref, err := scenarioJobCredentialCustodyRef(jobID)
	if err != nil {
		return ConnectorRecord{}, "", "", err
	}
	return record, payload, ref, nil
}

func (s *ConnectorStore) storeEphemeralCredentialCustodyLocked(ref string, payload string) {
	if s.ephemeralCustody == nil {
		s.ephemeralCustody = make(map[string][]byte)
	}
	s.clearEphemeralCredentialCustodyLocked(ref)
	s.ephemeralCustody[ref] = []byte(payload)
}

func (s *ConnectorStore) clearEphemeralCredentialCustodyLocked(ref string) bool {
	secret, ok := s.ephemeralCustody[ref]
	if !ok {
		return false
	}
	zeroProtectedConnectorBytes(secret)
	delete(s.ephemeralCustody, ref)
	return true
}

// LoadCredentialCustody opens one captured Job credential. It never falls
// back to the current Connector secret.
func (s *ConnectorStore) LoadCredentialCustody(ref string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	validated, err := validateScenarioJobCredentialCustodyRef(ref)
	if err != nil {
		return "", err
	}
	if secret, ok := s.ephemeralCustody[validated]; ok {
		return string(secret), nil
	}
	return s.readStoredSecretPayloadLocked(validated)
}

func (s *ConnectorStore) ReleaseCredentialCustody(ref string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	validated, err := validateScenarioJobCredentialCustodyRef(ref)
	if err != nil {
		return err
	}
	if s.clearEphemeralCredentialCustodyLocked(validated) {
		return nil
	}
	return s.deleteSecretPayloadLocked(validated)
}

// EphemeralCustodyCount returns the number of active in-memory immediate
// execution credential custody entries held by the store.
func (s *ConnectorStore) EphemeralCustodyCount() int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.ephemeralCustody)
}

func scenarioJobCredentialCustodyRef(jobID string) (string, error) {
	id, err := sanitizeConnectorID(jobID)
	if err != nil {
		return "", fmt.Errorf("resolve ScenarioJob credential custody: %w", err)
	}
	return scenarioJobCredentialCustodyPrefix + id, nil
}

// CredentialCustodyRefForJob returns the opaque secret-store identity reserved
// for one exact ScenarioJob before any credential material is copied.
func CredentialCustodyRefForJob(jobID string) (string, error) {
	return scenarioJobCredentialCustodyRef(jobID)
}

func validateScenarioJobCredentialCustodyRef(ref string) (string, error) {
	validated, err := sanitizeConnectorID(ref)
	if err != nil {
		return "", fmt.Errorf("resolve ScenarioJob credential custody: %w", err)
	}
	if !strings.HasPrefix(validated, scenarioJobCredentialCustodyPrefix) || strings.TrimPrefix(validated, scenarioJobCredentialCustodyPrefix) == "" {
		return "", fmt.Errorf("ScenarioJob credential custody reference is invalid")
	}
	return validated, nil
}

// ValidateCredentialCustodyRefForJob verifies that one opaque credential
// custody reference belongs to the exact ScenarioJob generation being loaded.
func ValidateCredentialCustodyRefForJob(ref string, jobID string) error {
	validated, err := validateScenarioJobCredentialCustodyRef(ref)
	if err != nil {
		return err
	}
	expected, err := scenarioJobCredentialCustodyRef(jobID)
	if err != nil {
		return err
	}
	if validated != expected {
		return fmt.Errorf("ScenarioJob credential custody reference does not belong to job %q", strings.TrimSpace(jobID))
	}
	return nil
}

// ReconcileStartup performs startup reconciliation:
// 1. Clean up delete_pending residuals
// 2. Sync has_credential flags
func (s *ConnectorStore) ReconcileStartup() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	records, err := s.loadRegistryLocked()
	if err != nil {
		return fmt.Errorf("load registry: %w", err)
	}

	dirty := false

	// Remove delete_pending residuals
	filtered := make([]ConnectorRecord, 0, len(records))
	for _, r := range records {
		if r.DeletePending {
			_ = s.deleteSecretPayloadLocked(r.ConnectorID)
			dirty = true
			continue
		}
		if normalized := normalizeAuthKind(r.AuthKind); r.AuthKind != normalized {
			r.AuthKind = normalized
			dirty = true
		}
		filtered = append(filtered, r)
	}
	records = filtered

	// Sync has_credential only from the protected credential store.
	for i := range records {
		r := &records[i]
		hasCred := false
		if r.HasCredential {
			secret, readErr := s.readStoredSecretPayloadLocked(r.ConnectorID)
			if readErr != nil {
				return fmt.Errorf("load credential %q: %w", r.ConnectorID, readErr)
			}
			hasCred = strings.TrimSpace(secret) != ""
		}
		if r.HasCredential != hasCred {
			r.HasCredential = hasCred
			dirty = true
		}
	}

	if dirty {
		if err := s.persistRegistryLocked(records); err != nil {
			return fmt.Errorf("persist reconciled registry: %w", err)
		}
	}
	return nil
}

// --- internal helpers ---

func (s *ConnectorStore) loadRegistryLocked() ([]ConnectorRecord, error) {
	data, err := os.ReadFile(s.registryPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read registry: %w", err)
	}
	if len(bytes.TrimSpace(data)) == 0 {
		slog.Warn("connector registry file is whitespace-only; treating as empty store", "path", s.registryPath)
		return nil, nil
	}
	var records []ConnectorRecord
	if err := json.Unmarshal(data, &records); err != nil {
		return nil, fmt.Errorf("parse registry: %w", err)
	}
	return records, nil
}

func (s *ConnectorStore) persistRegistryLocked(records []ConnectorRecord) error {
	data, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal registry: %w", err)
	}
	data = append(data, '\n')
	return atomicWriteFile(s.registryPath, data, 0o600)
}

func (s *ConnectorStore) writeSecretPayloadLocked(connectorID string, payload string) error {
	sanitized, err := sanitizeConnectorID(connectorID)
	if err != nil {
		return fmt.Errorf("resolve credential key: %w", err)
	}
	if err := s.secretStore.WriteSecret(sanitized, payload); err != nil {
		return err
	}
	return nil
}

func (s *ConnectorStore) readSecretPayloadLocked(connectorID string) (string, error) {
	return s.readStoredSecretPayloadLocked(connectorID)
}

func (s *ConnectorStore) readStoredSecretPayloadLocked(connectorID string) (string, error) {
	sanitized, err := sanitizeConnectorID(connectorID)
	if err != nil {
		return "", fmt.Errorf("resolve credential key: %w", err)
	}

	if secret, ok, err := s.secretStore.ReadSecret(sanitized); err != nil {
		return "", err
	} else if ok {
		return secret, nil
	}

	return "", nil
}

func (s *ConnectorStore) deleteSecretPayloadLocked(connectorID string) error {
	sanitized, err := sanitizeConnectorID(connectorID)
	if err != nil {
		return fmt.Errorf("resolve credential key: %w", err)
	}
	if err := s.secretStore.DeleteSecret(sanitized); err != nil {
		return err
	}
	return nil
}

func (s *ConnectorStore) getRecordLocked(connectorID string) (ConnectorRecord, bool, error) {
	sanitized, err := sanitizeConnectorID(connectorID)
	if err != nil {
		return ConnectorRecord{}, false, fmt.Errorf("resolve connector id: %w", err)
	}
	records, err := s.loadRegistryLocked()
	if err != nil {
		return ConnectorRecord{}, false, fmt.Errorf("load registry: %w", err)
	}
	for _, r := range records {
		if r.ConnectorID == sanitized && !r.DeletePending {
			return r, true, nil
		}
	}
	return ConnectorRecord{}, false, nil
}

func sanitizeConnectorID(connectorID string) (string, error) {
	trimmed := strings.TrimSpace(connectorID)
	if trimmed == "" {
		return "", fmt.Errorf("connector id is required")
	}
	if trimmed == "." || trimmed == ".." {
		return "", fmt.Errorf("connector id %q is not allowed", trimmed)
	}
	if trimmed != filepath.Base(trimmed) || strings.Contains(trimmed, "/") || strings.Contains(trimmed, "\\") {
		return "", fmt.Errorf("connector id %q must not contain path separators", trimmed)
	}
	return trimmed, nil
}

// atomicWriteFile writes content atomically: temp → fsync → rename → fsync parent dir.
func atomicWriteFile(path string, content []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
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

	// fsync parent directory for durability
	d, err := os.Open(dir)
	if err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}
