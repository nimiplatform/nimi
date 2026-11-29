package externalexec

import (
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

const maxBearerTokenBytes = 16 * 1024

// ErrProtectedExternalExecCustodyRequired is returned when a BEARER_TOKEN
// ExternalExecutor attempts credential read/write/delete without protected custody.
var ErrProtectedExternalExecCustodyRequired = errors.New("protected external executor custody required")

type unavailableSecretStore struct{}

func newUnavailableSecretStore() connector.SecretStore {
	return unavailableSecretStore{}
}

func (unavailableSecretStore) WriteSecret(string, string) error {
	return ErrProtectedExternalExecCustodyRequired
}

func (unavailableSecretStore) ReadSecret(string) (string, bool, error) {
	return "", false, ErrProtectedExternalExecCustodyRequired
}

func (unavailableSecretStore) DeleteSecret(string) error {
	return ErrProtectedExternalExecCustodyRequired
}

type memorySecretStore struct {
	mu      sync.Mutex
	secrets map[string]string
}

// NewMemorySecretStore returns an in-memory connector.SecretStore for unit tests
// without depending on host OS keychain custody.
func NewMemorySecretStore() connector.SecretStore {
	return &memorySecretStore{secrets: make(map[string]string)}
}

func (m *memorySecretStore) WriteSecret(id string, payload string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.secrets[id] = payload
	return nil
}

func (m *memorySecretStore) ReadSecret(id string) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	secret, ok := m.secrets[id]
	return secret, ok, nil
}

func (m *memorySecretStore) DeleteSecret(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.secrets, id)
	return nil
}

func validateBearerToken(raw string) (string, error) {
	token := strings.TrimSpace(raw)
	if token == "" {
		return "", errors.New("bearer_token is required")
	}
	if len(token) > maxBearerTokenBytes {
		return "", fmt.Errorf("bearer_token exceeds %d bytes", maxBearerTokenBytes)
	}
	for i := 0; i < len(token); i++ {
		c := token[i]
		if c < 0x20 || c == 0x7f {
			return "", errors.New("bearer_token contains invalid control characters")
		}
	}
	return token, nil
}
