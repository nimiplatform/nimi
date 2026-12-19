package remoteexecution

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestCloudTextTimingTracksOneRealRequestWithoutContents(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("x-request-id", "private-response")
		switch calls.Add(1) {
		case 1:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"candidates":[{"content":{"parts":[{"text":"private-sync"}]},"finishReason":"STOP"}]}`)
		case 2:
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, ": keepalive\n\ndata: "+`{"responseId":"private-id"}`+"\n\n")
			_, _ = io.WriteString(w, "data: "+`{"candidates":[{"content":{"parts":[{"thought":true,"text":"private-text"}]}}]}`+"\n\n")
			_, _ = io.WriteString(w, "data: "+`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"move","args":{"x":"private-args"}},"thoughtSignature":"private-signature"}]},"finishReason":"STOP"}]}`+"\n\n")
		case 3:
			http.Error(w, "private-status", http.StatusServiceUnavailable)
		case 4, 5:
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: "+`{"candidates":[{"content":{"parts":[{"text":"private-text"}]}}]}`+"\n\n")
		default:
			t.Error("unexpected replay")
		}
	}))
	defer server.Close()
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(connector.ConnectorRecord{
		Kind:      runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:   "private-account", Provider: "gemini", Endpoint: server.URL,
		Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "private-credential")
	if err != nil {
		t.Fatal(err)
	}
	host := NewProviderTextHost(store, nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}), auditlog.New(32), true)
	audit := TextDispatchAudit{AccountID: "private-account", ConnectorID: record.ConnectorID, AppID: "private-app", CapabilityContract: "text.generate"}
	target := CloudDialectTarget{ProviderID: "gemini", ModelID: "gemini-4-neon", Dialect: nimillm.DialectGeminiGenerateContent, Capability: "text.generate"}
	_, req := remoteHostTextInput()
	req.Messages[0].Parts[0].Text = "private-input"
	req.Tools = []nimillm.TextToolDefinition{{Name: "move", ParametersJSONSchema: []byte(`{"type":"object","properties":{"x":{"type":"string"}}}`)}}
	for i := 1; i <= 5; i++ {
		ctx, timing := nimillm.WithProviderTextTiming(context.Background())
		if i == 1 {
			_, err = host.ExecuteText(ctx, record, target, req, nil, audit)
		} else {
			err = host.StreamText(ctx, record, target, req, nil, nimillm.TextStreamEmitterFunc(func(d nimillm.TextStreamDelta) error {
				if i == 5 {
					return context.Canceled
				}
				return nil
			}), audit)
		}
		if (i <= 2) != (err == nil) {
			t.Fatalf("call %d: %v", i, err)
		}
		kv := timing.Fields()
		line := fmt.Sprint(kv)
		for _, value := range []string{"private", server.URL, "127.0.0.1", "generateContent", "move", "gemini-4-neon", record.ConnectorID} {
			if strings.Contains(line, value) {
				t.Fatalf("unsafe observations: %s", line)
			}
		}
		fields := map[string]any{}
		for j := 0; j < len(kv); j += 2 {
			fields[kv[j].(string)] = kv[j+1]
		}
		if fields["provider_dns_ms"] != nil || fields["provider_tls_ms"] != nil || fields["provider_write_ms"] == nil || fields["provider_first_byte_ms"] == nil {
			t.Fatalf("invalid loopback observations: %v", fields)
		}
		if i == 1 && (fields["provider_connection"] != "new" || fields["provider_connect_ms"] == nil) {
			t.Fatalf("missing new connection: %v", fields)
		}
		if i == 2 && (fields["provider_connection"] != "reused" || fields["provider_connect_ms"] != nil) {
			t.Fatalf("missing reuse: %v", fields)
		}
		if (fields["provider_complete_ms"] != nil) != (i <= 2) || (fields["provider_first_event_ms"] != nil) != (i == 2 || i >= 4) || (fields["provider_first_tool_ms"] != nil) != (i == 2) {
			t.Fatalf("milestones crossed calls: %d %v", i, fields)
		}
		if i > 2 && fields["provider_failure_class"] != []string{"http_status", "wire_decode", "canceled"}[i-3] {
			t.Fatalf("unclassified failure %d: %v", i, fields)
		}
	}
}
