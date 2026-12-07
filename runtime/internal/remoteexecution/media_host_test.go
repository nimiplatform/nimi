package remoteexecution

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestOriginalAsyncDialectMismatchFailsBeforeCredentialAccess(t *testing.T) {
	target := CloudDialectTarget{
		ProviderID: "volcengine",
		ModelID:    "doubao-seedance-2-5-260328",
		Dialect:    nimillm.DialectVolcengineArkVideo,
		Capability: aicapabilities.VideoGenerate,
	}
	// No Connector store exists: neither observation nor cancellation may open
	// credentials for a receipt belonging to another wire dialect.
	host := NewProviderMediaHost(nil, nil, auditlog.New(16, 16), true)
	receipt := &nimillm.AsyncTaskReceipt{
		Version:           nimillm.AsyncTaskReceiptVersion,
		DialectID:         nimillm.DialectDashScopeVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "original",
		QueryPathTemplate: "/api/v1/tasks/{task_id}",
		EndpointOrigin:    "https://ark.cn-beijing.volces.com",
		BindingOwner:      "volcengine",
		ExpectedMIME:      "video/mp4",
	}
	dispatch := MediaDispatchAudit{AppID: "app", AccountID: "account", TraceID: "trace-dialect-mismatch", Provider: "volcengine", CapabilityContract: aicapabilities.VideoGenerate}
	_, _, err := host.ObserveNativeTask(context.Background(), connector.ConnectorRecord{}, target, receipt, dispatch)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("observation mismatch: %v", err)
	}
	_, err = host.StopNativeTask(context.Background(), connector.ConnectorRecord{}, target, receipt, dispatch)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("cancellation mismatch: %v", err)
	}
}

func TestProviderMediaHostAuditsActualAlibabaCleanupOutcome(t *testing.T) {
	for _, outcome := range []string{"confirmed_canceled", "not_cancelable"} {
		t.Run(outcome, func(t *testing.T) {
			var polls, cancels atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/api/v1/tasks/private-task":
					polls.Add(1)
					if cancels.Load() == 0 {
						_, _ = fmt.Fprint(w, `{"output":{"task_id":"private-task","task_status":"RUNNING"}}`)
					} else {
						_, _ = fmt.Fprint(w, `{"output":{"task_id":"private-task","task_status":"CANCELED"}}`)
					}

				case r.Method == http.MethodPost && r.URL.Path == "/api/v1/tasks/private-task/cancel":
					cancels.Add(1)
					if outcome == "not_cancelable" {
						w.WriteHeader(http.StatusBadRequest)
						if _, err := fmt.Fprint(w, `{"code":"UnsupportedOperation","message":"running task"}`); err != nil {
							t.Errorf("write cancellation refusal: %v", err)
						}
					} else {
						if _, err := fmt.Fprint(w, `{"request_id":"private-request"}`); err != nil {
							t.Errorf("write cancellation acknowledgement: %v", err)
						}
					}
				default:
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			store := connector.NewConnectorStoreWithSecretStore(t.TempDir(), &trackingSecretStore{values: map[string]string{}})
			record, err := store.Create(connector.ConnectorRecord{
				Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED, OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
				OwnerID: "account-a", Provider: "dashscope", Endpoint: server.URL, Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
			}, "cleanup-scoped-secret")
			if err != nil {
				t.Fatal(err)
			}
			target := CloudDialectTarget{
				ProviderID: "dashscope",
				ModelID:    "wan2.7-t2v",
				Dialect:    nimillm.DialectDashScopeVideo,
				Capability: "video.generate",
			}
			audit := auditlog.New(16, 16)
			host := NewProviderMediaHost(store, nimillm.NewCloudProvider(nimillm.CloudConfig{HTTPTimeout: time.Second, AllowLoopbackEndpoint: true}), audit, true)
			captured, ref, err := store.CaptureCredentialCustody(record.ConnectorID, "original-cleanup-job")
			if err != nil {
				t.Fatal(err)
			}
			captured.CredentialCustodyRef = ref
			receipt := &nimillm.AsyncTaskReceipt{
				Version:           nimillm.AsyncTaskReceiptVersion,
				DialectID:         nimillm.DialectDashScopeVideo,
				Capability:        aicapabilities.VideoGenerate,
				TaskID:            "private-task",
				QueryPathTemplate: "/api/v1/tasks/{task_id}",
				EndpointOrigin:    server.URL,
				BindingOwner:      record.ConnectorID,
				ExpectedMIME:      "video/mp4",
				Extra:             map[string]string{nimillm.ReceiptExtraConnectorID: record.ConnectorID},
			}
			dispatch := MediaDispatchAudit{
				AppID: "app", AccountID: "account-a", TraceID: "trace-cleanup",
				Provider: "dashscope", ProviderModelID: "wan2.7-t2v",
				WireDialect: nimillm.DialectDashScopeVideo, CapabilityContract: "video.generate",
			}
			actual, err := host.StopNativeTask(WithAsyncJob(context.Background()), captured, target, receipt, dispatch)
			if string(actual) != outcome || cancels.Load() != 1 {
				t.Fatalf("explicit stop: %s %v count=%d", actual, err, cancels.Load())
			}
			if outcome == "confirmed_canceled" && polls.Load() != 1 {
				t.Fatalf("confirmed cancellation did not poll task status: polls=%d", polls.Load())
			}
			if outcome == "not_cancelable" && polls.Load() != 0 {
				t.Fatalf("non-cancelable task polled unnecessarily: polls=%d", polls.Load())
			}

			events, err := audit.ListEvents(&runtimev1.ListAuditEventsRequest{})
			if err != nil {
				t.Fatal(err)
			}
			found := false
			for _, event := range events.GetEvents() {
				raw, _ := protojson.Marshal(event)
				for _, private := range []string{"cleanup-scoped-secret", "private-task", "private-request"} {
					if strings.Contains(string(raw), private) {
						t.Fatal("private provider state leaked into audit")
					}
				}
				if event.Operation == "remote_execution_host.media.canceled" {
					found = true
					fields := event.GetPayload().GetFields()
					if fields["provider_cleanup_outcome"].GetStringValue() != outcome || fields["provider_stop_guaranteed"].GetBoolValue() {
						t.Fatalf("cleanup audit=%s", raw)
					}
				}
			}
			if !found {
				t.Fatal("missing terminal Host cleanup audit")
			}
		})
	}
}

func TestProviderMediaHostOpensCredentialOnlyInsideDispatch(t *testing.T) {
	mp3, err := os.ReadFile("../nimillm/testdata/tone-24k.mp3")
	if err != nil {
		t.Fatal(err)
	}
	const secret = "media-host-scope-secret"
	var authorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/audio/speech" {
			http.NotFound(w, r)
			return
		}
		authorization = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(mp3)
	}))
	defer server.Close()

	secrets := &trackingSecretStore{values: map[string]string{}}
	store := connector.NewConnectorStoreWithSecretStore(t.TempDir(), secrets)
	record, err := store.Create(connector.ConnectorRecord{
		Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED, OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID: "account-a", Provider: "openai", Endpoint: server.URL, Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, secret)
	if err != nil {
		t.Fatal(err)
	}
	secrets.mu.Lock()
	secrets.reads = 0
	secrets.mu.Unlock()

	target, req := remoteMediaHostSpeechInput()
	audit := auditlog.New(16, 16)
	transport := nimillm.NewCloudProvider(nimillm.CloudConfig{HTTPTimeout: time.Second, AllowLoopbackEndpoint: true})
	host := NewProviderMediaHost(store, transport, audit, true)
	response, err := host.ExecuteSpeech(context.Background(), record, target, req, nil, MediaDispatchAudit{
		AppID: "app", AccountID: "account-a", TraceID: "trace-media", CapabilityContract: "audio.synthesize",
		ImplementationID: "cloud.audio.openai", DriverID: "driver.openai", DriverDialect: nimillm.DialectOpenAIAudioSpeech,
		ConnectorID: record.ConnectorID, Provider: "openai", ProviderModelID: "tts-1", WireDialect: nimillm.DialectOpenAIAudioSpeech,
	})
	if err != nil {
		t.Fatalf("ExecuteSpeech: %v", err)
	}
	defer capabilitydriver.CloseArtifactBodies(response.ArtifactBodies)
	if len(response.Artifacts) != 1 || response.Artifacts[0].GetMimeType() != "audio/mpeg" ||
		string(response.ArtifactBodies[response.Artifacts[0].GetArtifactId()].BoundedBytes()) != string(mp3) {
		t.Fatalf("ExecuteSpeech response=%+v", response)
	}
	if authorization != "Bearer "+secret {
		t.Fatalf("authorization=%q", authorization)
	}
	secrets.mu.Lock()
	reads := secrets.reads
	secrets.mu.Unlock()
	if reads != 1 {
		t.Fatalf("credential reads=%d, want one dispatch-scoped read", reads)
	}
	events, err := audit.ListEvents(&runtimev1.ListAuditEventsRequest{})
	if err != nil || len(events.GetEvents()) != 2 {
		t.Fatalf("audit events=%+v err=%v", events, err)
	}
	for _, event := range events.GetEvents() {
		raw, _ := protojson.Marshal(event)
		if strings.Contains(string(raw), secret) {
			t.Fatalf("secret leaked to audit: %s", raw)
		}
		if got := event.GetPayload().GetFields()["polling_visibility"].GetStringValue(); got != "remote_host_private" {
			t.Fatalf("polling_visibility=%q", got)
		}
	}
}

func remoteMediaHostSpeechInput() (CloudDialectTarget, *nimillm.SpeechRequest) {
	target := CloudDialectTarget{
		ProviderID: "openai",
		ModelID:    "tts-1",
		Dialect:    nimillm.DialectOpenAIAudioSpeech,
		Capability: "audio.synthesize",
	}
	req := &nimillm.SpeechRequest{
		Text:     "hello",
		VoiceRef: "alloy",
	}
	return target, req
}
