package connector

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
)

func TestManagedConnectorChecksReachExactReadOnlyEndpoints(t *testing.T) {
	for _, tc := range []struct{ provider, base, path string }{
		{"groq", "/openai/v1", "/openai/v1/models"},
		{"fireworks", "/inference/v1", "/v1/accounts/fireworks/models"},
		{"qianfan", "/proxy/v2", "/proxy/v2/models"},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			svc := newTestService(t)
			ctx := userContext("user-1")
			var hits atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != tc.path || r.Header.Get("Authorization") != "Bearer fixture-key" {
					t.Errorf("wrong probe route or authentication: %s %s", r.Method, r.URL.Path)
				}
				if hits.Add(1) == 2 {
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				_, _ = w.Write([]byte(`{"data":[]}`))
			}))
			defer server.Close()
			svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}))
			created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: tc.provider, Endpoint: server.URL + tc.base, ApiKey: "fixture-key"})
			if err != nil {
				t.Fatal(err)
			}
			req := &runtimev1.TestConnectorRequest{ConnectorId: created.GetConnector().GetConnectorId()}
			checked, err := svc.TestConnector(ctx, req)
			if err != nil || !checked.GetAck().GetOk() || !checked.GetConnector().GetLastCheck().GetOk() || hits.Load() != 1 {
				t.Fatalf("check: %v %v hits=%d", checked, err, hits.Load())
			}
			rejected, err := svc.TestConnector(ctx, req)
			if err != nil || rejected.GetAck().GetOk() || hits.Load() != 2 ||
				rejected.GetAck().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED ||
				rejected.GetAck().GetActionHint() != "refresh_provider_api_key_or_reconnect_connector" ||
				rejected.GetConnector().GetLastCheck().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
				t.Fatalf("rejected credential: %v %v hits=%d", rejected, err, hits.Load())
			}
			record, _, err := svc.store.Get(req.ConnectorId)
			if err != nil {
				t.Fatal(err)
			}
			if _, ok := svc.store.cachedModels(record); ok {
				t.Fatal("diagnostic hydrated discovery inventory")
			}
		})
	}
}

func TestConnectorUnsupportedCheckRetainsActionHint(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("unsupported check contacted the provider")
	}))
	defer server.Close()
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "volcengine_openspeech", Endpoint: server.URL, ApiKey: "fixture-key"})
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{ConnectorId: created.GetConnector().GetConnectorId()})
	if err != nil || result.GetAck().GetOk() || result.GetAck().GetReasonCode() != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED ||
		result.GetAck().GetActionHint() != "verify_openspeech_with_explicit_speech_task" {
		t.Fatalf("unsupported probe: %v %v", result, err)
	}
}

func TestConnectorCheckRejectsLateReplyAfterCredentialReplacement(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	entered, resume := make(chan struct{}), make(chan struct{})
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hits.Add(1) == 1 {
			close(entered)
			select {
			case <-resume:
			case <-r.Context().Done():
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true, HTTPTimeout: 3 * time.Second}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "groq", Endpoint: server.URL, ApiKey: "original"})
	if err != nil {
		t.Fatal(err)
	}
	id := created.GetConnector().GetConnectorId()
	done := make(chan error, 1)
	go func() {
		_, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{ConnectorId: id})
		done <- err
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		close(resume)
		t.Fatal("probe did not start")
	}
	replacement := "replacement"
	_, err = svc.store.Update(id, ConnectorMutations{SecretPayload: &replacement})
	close(resume)
	if err != nil {
		t.Fatal(err)
	}
	if reason, _ := grpcerr.ExtractReasonCode(<-done); reason != runtimev1.ReasonCode_AI_CONNECTOR_INVALID {
		t.Fatalf("late observation: %v", reason)
	}
	current, ok, err := svc.store.Get(id)
	if err != nil || !ok || current.LastCheck != nil || hits.Load() != 1 {
		t.Fatalf("late reply overwrote the replacement: check=%v err=%v hits=%d", current.LastCheck, err, hits.Load())
	}
}

func TestConnectionCheckPersistsSuccessFailureAndDoesNotProbeOnRead(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	code, hits := http.StatusOK, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.Header.Get("Authorization") != "Bearer managed-key" {
			t.Error("check did not use the captured credential")
		}
		w.WriteHeader(code)
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer server.Close()
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true, HTTPTimeout: time.Second}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "openai", Endpoint: server.URL, ApiKey: "managed-key"})
	if err != nil {
		t.Fatal(err)
	}
	id := created.Connector.ConnectorId
	for _, httpCode := range []int{http.StatusOK, http.StatusUnauthorized} {
		code = httpCode
		result, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{ConnectorId: id})
		if err != nil {
			t.Fatal(err)
		}
		check := result.GetConnector().GetLastCheck()
		if check == nil || check.Ok != (code == http.StatusOK) || check.CheckedAt == nil {
			t.Fatalf("bad observation: %v", result)
		}
		reopened := NewConnectorStoreWithSecretStore(filepath.Dir(svc.store.registryPath), svc.store.secretStore)
		stored, found, err := reopened.Get(id)
		if err != nil || !found || stored.LastCheck == nil || stored.LastCheck.OK != check.Ok {
			t.Fatalf("check was not durable: %+v %v", stored, err)
		}
		before := hits
		if _, err := svc.ListConnectors(ctx, &runtimev1.ListConnectorsRequest{}); err != nil {
			t.Fatal(err)
		}
		if hits != before {
			t.Fatal("reading inventory probed the provider")
		}
	}
}

func TestConnectionCheckInvalidationAndStaleCompletion(t *testing.T) {
	store := newTestStore(t)
	record, err := store.Create(ConnectorRecord{ConnectorID: "checked", Provider: "openai", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE}, "key-one")
	if err != nil {
		t.Fatal(err)
	}
	check := ConnectionCheck{OK: true, Reason: runtimev1.ReasonCode_ACTION_EXECUTED, StartedAt: 10, CheckedAt: 100}
	if _, accepted, err := store.saveConnectionCheck(record, check); err != nil || !accepted {
		t.Fatalf("save: %v", err)
	}
	label := "New name"
	renamed, err := store.Update(record.ConnectorID, ConnectorMutations{Label: &label})
	if err != nil || renamed.LastCheck == nil {
		t.Fatalf("rename lost check: %v", err)
	}
	if _, accepted, err := store.saveConnectionCheck(record, ConnectionCheck{StartedAt: 9}); err != nil || accepted {
		t.Fatalf("older result accepted: %v", err)
	}
	key := "key-two"
	updated, err := store.Update(record.ConnectorID, ConnectorMutations{SecretPayload: &key})
	if err != nil || updated.LastCheck != nil {
		t.Fatalf("new credential retained old check: %v", err)
	}
	if _, accepted, err := store.saveConnectionCheck(record, ConnectionCheck{OK: true, StartedAt: 20}); err != nil || accepted {
		t.Fatalf("old credential result accepted: %v", err)
	}
	if _, accepted, err := store.saveConnectionCheck(updated, check); err != nil || !accepted {
		t.Fatalf("new credential check: %v", err)
	}
	endpoint := "https://other.example"
	updated, err = store.Update(record.ConnectorID, ConnectorMutations{Endpoint: &endpoint})
	if err != nil || updated.LastCheck != nil {
		t.Fatalf("new endpoint retained old check: %v", err)
	}
}

func TestExecutionCredentialRejectionDoesNotConfusePermissionsOrTransport(t *testing.T) {
	store := newTestStore(t)
	record, err := store.Create(ConnectorRecord{ConnectorID: "execution", Provider: "openai", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE}, "key")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.saveConnectionCheck(record, ConnectionCheck{OK: true, StartedAt: 1, CheckedAt: 1}); err != nil {
		t.Fatal(err)
	}
	for _, code := range []int{403, 404, 429, 500, 504} {
		if err := store.ObserveCredentialFailure(record, time.Now(), nimillm.MapProviderHTTPError(code, nil)); err != nil {
			t.Fatal(err)
		}
		current, _, _ := store.Get(record.ConnectorID)
		if !current.LastCheck.OK {
			t.Fatalf("HTTP %d invalidated credentials", code)
		}
	}
	unauthorized := grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, grpcerr.ReasonOptions{Metadata: map[string]string{"provider_http_status": "401"}})
	if err := store.ObserveCredentialFailure(record, time.Now(), unauthorized); err != nil {
		t.Fatal(err)
	}
	current, _, _ := store.Get(record.ConnectorID)
	if current.LastCheck.OK || current.LastCheck.Reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatal("credential rejection did not update check")
	}
	key := "replacement"
	if _, err := store.Update(record.ConnectorID, ConnectorMutations{SecretPayload: &key}); err != nil {
		t.Fatal(err)
	}
	if err := store.ObserveCredentialFailure(record, time.Now(), unauthorized); err != nil {
		t.Fatal(err)
	}
	current, _, _ = store.Get(record.ConnectorID)
	if current.LastCheck != nil {
		t.Fatal("old request invalidated replacement credential")
	}
}
