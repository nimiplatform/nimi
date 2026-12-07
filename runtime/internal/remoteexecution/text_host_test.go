package remoteexecution

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/encoding/protojson"
)

type trackingSecretStore struct {
	mu     sync.Mutex
	values map[string]string
	reads  int
}

func (s *trackingSecretStore) WriteSecret(id string, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.values[id] = value
	return nil
}

func (s *trackingSecretStore) ReadSecret(id string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reads++
	value, ok := s.values[id]
	return value, ok, nil
}

func (s *trackingSecretStore) DeleteSecret(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.values, id)
	return nil
}

func TestProviderTextHostOpensCredentialOnlyForDispatchAndAuditsSafely(t *testing.T) {
	const secret = "host-scope-secret-value"
	var authorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorization = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{"message": map[string]any{"content": "remote ok"}, "finish_reason": "stop"}},
		})
	}))
	defer server.Close()

	secrets := &trackingSecretStore{values: map[string]string{}}
	store := connector.NewConnectorStoreWithSecretStore(t.TempDir(), secrets)
	record, err := store.Create(connector.ConnectorRecord{
		Kind:      runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:   "account-a", Provider: "openai", Endpoint: server.URL,
		Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, secret)
	if err != nil {
		t.Fatal(err)
	}
	secrets.mu.Lock()
	secrets.reads = 0
	secrets.mu.Unlock()

	target, req := remoteHostTextInput()
	audit := auditlog.New(16, 16)
	transport := nimillm.NewCloudProvider(nimillm.CloudConfig{HTTPTimeout: time.Second, AllowLoopbackEndpoint: true})
	host := NewProviderTextHost(store, transport, audit, true)
	response, err := host.ExecuteText(context.Background(), record, target, req, nil, TextDispatchAudit{
		AppID: "app", AccountID: "account-a", TraceID: "trace", CapabilityContract: "text.generate",
		ImplementationID: "cloud.text.openai", DriverID: "driver.openai", DriverDialect: nimillm.DialectOpenAIChatCompletions,
		ConnectorID: record.ConnectorID, Provider: "openai", ProviderModelID: "gpt-4o-mini", WireDialect: nimillm.DialectOpenAIChatCompletions,
	})
	if err != nil {
		t.Fatalf("ExecuteText: %v", err)
	}
	if response == nil || response.Text != "remote ok" {
		t.Fatalf("ExecuteText response = %+v", response)
	}
	if authorization != "Bearer "+secret {
		t.Fatalf("provider authorization header = %q", authorization)
	}
	secrets.mu.Lock()
	reads := secrets.reads
	secrets.mu.Unlock()
	if reads != 1 {
		t.Fatalf("credential reads = %d, want exactly one request-scoped read", reads)
	}
	if strings.Contains(target.ProviderModelID(), secret) || strings.Contains(response.Text, secret) {
		t.Fatal("credential escaped into Driver carriers")
	}
	events, err := audit.ListEvents(&runtimev1.ListAuditEventsRequest{})
	if err != nil || len(events.GetEvents()) != 2 {
		t.Fatalf("dispatch audit = %+v, %v", events, err)
	}
	for _, event := range events.GetEvents() {
		raw, _ := protojson.Marshal(event)
		if strings.Contains(string(raw), secret) {
			t.Fatalf("credential leaked to audit: %s", raw)
		}
		if _, exists := event.GetPayload().GetFields()["fallback"]; exists {
			t.Fatalf("remote dispatch recorded a fallback decision: %s", raw)
		}
	}
}

func remoteHostTextInput() (CloudDialectTarget, *nimillm.TextRequest) {
	target := CloudDialectTarget{
		ProviderID: "openai",
		ModelID:    "gpt-4o-mini",
		Dialect:    nimillm.DialectOpenAIChatCompletions,
		Capability: "text.generate",
	}
	req := &nimillm.TextRequest{
		Messages: []nimillm.TextMessage{{
			Role:  nimillm.TextMessageRoleUser,
			Parts: []nimillm.TextContentPart{{Kind: nimillm.TextContentPartKindText, Text: "hello"}},
		}},
	}
	return target, req
}

func TestProviderTextCredentialRejectionUpdatesHistoricalCheck(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"invalid api key"}}`))
	}))
	defer server.Close()
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(connector.ConnectorRecord{Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-a",
		Provider: "openai", Endpoint: server.URL, Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE}, "expired-key")
	if err != nil {
		t.Fatal(err)
	}
	target, req := remoteHostTextInput()
	host := NewProviderTextHost(store, nimillm.NewCloudProvider(nimillm.CloudConfig{HTTPTimeout: time.Second, AllowLoopbackEndpoint: true}), auditlog.New(16, 16), true)
	_, err = host.ExecuteText(context.Background(), record, target, req, nil, TextDispatchAudit{AccountID: "account-a", ConnectorID: record.ConnectorID})
	if err == nil {
		t.Fatal("authentication failure was lost")
	}
	current, found, readErr := store.Get(record.ConnectorID)
	if readErr != nil || !found || current.LastCheck == nil || current.LastCheck.OK || current.LastCheck.Reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("execution did not persist credential rejection: %+v %v", current.LastCheck, readErr)
	}
}
