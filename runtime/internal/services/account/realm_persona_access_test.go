package account

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Both callers observed the same READY version. Force both PATCH requests
// to reach the Realm test endpoint before either one gets a reply.
func TestPersonaAccessConcurrentConfirmationAndPendingDelivery(t *testing.T) {
	const source = "persona-1"
	const resource = "voice-1"
	hash := strings.Repeat("d", 64)
	var changes atomic.Int32
	var delivered atomic.Bool
	both := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/realm/core/persona-characters/by-id/"+source && r.Method == "GET" {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": source, "ownerAccountId": "acct-1", "visibility": "private",
				"worldId": "world-1", "contentRevision": 6, "contentHash": hash})
			return
		}
		if r.URL.Path != "/api/resources/"+resource {
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		if r.Method == "PATCH" {
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 2 || body["expectedPublicationGeneration"] != float64(9) ||
				body["deliveryAccess"] != "PUBLIC" {
				t.Error("request changed from the approved generation")
			}
			n := changes.Add(1)
			if n == 2 {
				close(both)
			}
			select {
			case <-both:
			case <-time.After(3 * time.Second):
				t.Error("missing parallel PATCH")
				return
			}
			if n != 1 {
				w.WriteHeader(409)
				_ = json.NewEncoder(w).Encode(map[string]string{"code": "RESOURCE_ACCESS_VERSION_CONFLICT", "message": "conflict"})
				return
			}
		} else if r.Method != "GET" {
			t.Error("unexpected method")
			return
		}
		access, state, version := "SIGNED", "READY", 9
		if changes.Load() >= 2 {
			access, state = "PUBLIC", "PUBLISHING"
		}
		if delivered.Load() {
			state, version = "READY", 10
		}
		resourceRow := map[string]any{"id": resource, "sourceRef": personaAssetBinding(source, "voiceSample", hash),
			"controllerKind": "ACCOUNT", "controllerId": "acct-1", "resourceType": "AUDIO", "mimeType": "audio/wav",
			"status": "READY", "hashSha256": hash, "sizeBytes": 80, "deliveryAccess": access,
			"deliveryStatus": map[string]any{"state": state}, "delivery": nil}
		if state == "READY" {
			resourceRow["delivery"] = map[string]any{"resourceId": resource, "publicationGeneration": version, "contentVersion": hash,
				"policyVersion": "v2", "images": []any{}, "previewUrl": "https://media.example.test/audio-preview.mp3"}
		}
		_ = json.NewEncoder(w).Encode(resourceRow)
	}))
	defer server.Close()
	service := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, service)
	d := LocalAppCallerDecision{AccountID: "acct-1", RegisteredAppSubject: "app-studio", AccountGeneration: service.accountGeneration}
	current := func() error { return nil }
	change := func() (*runtimev1.LocalAppPersonaMediaReceipt, error) {
		return service.ChangeOwnedPersonaMediaAccess(context.Background(), d, &runtimev1.SetLocalAppPersonaMediaAccessRequest{
			PersonaCharacterId: source, BaseContentHash: hash, BaseContentRevision: 6, ExpectedPublicationGeneration: 9, Role: "voiceSample",
			ResourceId: resource, Sha256: "sha256:" + hash, ExpectedAccess: "SIGNED", DeliveryAccess: "PUBLIC", Confirmed: true}, current)
	}
	type outcome struct {
		status *runtimev1.LocalAppPersonaMediaReceipt
		err    error
	}
	results := make(chan outcome, 2)
	for range 2 {
		go func() { r, e := change(); results <- outcome{r, e} }()
	}
	accepted, conflicts := 0, 0
	for range 2 {
		out := <-results
		if out.err != nil {
			if rc, ok := grpcerr.ExtractReasonCode(out.err); !ok || rc != runtimev1.ReasonCode_REALM_CONFLICT || status.Code(out.err) != codes.Aborted {
				t.Fatalf("wrong conflict %v", out.err)
			}
			conflicts++
		} else {
			if out.status.GetReady() || out.status.PublicationGeneration != nil || out.status.DeliveryAccess != "PUBLIC" || out.status.DeliveryState != "PUBLISHING" {
				t.Fatalf("pending PATCH is not delivery: %v", out.status)
			}
			accepted++
		}
	}
	if accepted != 1 || conflicts != 1 || changes.Load() != 2 {
		t.Fatalf("accepted=%d conflicts=%d writes=%d", accepted, conflicts, changes.Load())
	}
	if _, err := change(); status.Code(err) != codes.Aborted || changes.Load() != 2 {
		t.Fatal("pending delivery allowed another write")
	}
	delivered.Store(true)
	checked, err := service.InspectOwnedPersonaMedia(context.Background(), d, &runtimev1.InspectLocalAppPersonaMediaRequest{
		PersonaCharacterId: source, BaseContentHash: hash, BaseContentRevision: 6, ResourceId: resource, Role: "voiceSample"}, current)
	if err != nil || !checked.Ready || checked.GetPublicationGeneration() != 10 || changes.Load() != 2 {
		t.Fatalf("new delivery: %v %v", checked, err)
	}
}

func TestPersonaAccessConflictClassificationDoesNotLeakOrRetry(t *testing.T) {
	for _, tc := range []struct {
		field, code string
		reason      runtimev1.ReasonCode
		status      codes.Code
	}{
		{"reasonCode", "AUTH_ACCOUNT_CONTEXT_CHANGED", runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED, codes.PermissionDenied},
		{"code", "RESOURCE_ACCESS_VERSION_CONFLICT", runtimev1.ReasonCode_REALM_CONFLICT, codes.Aborted},
	} {
		t.Run(tc.code, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(409)
				_ = json.NewEncoder(w).Encode(map[string]string{tc.field: tc.code, "message": "sensitive message"})
			}))
			defer server.Close()
			s := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, s)
			ctx := context.Background()
			cred, err := s.captureRealmSourceMaterializationCredential(ctx, "acct-1")
			if err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(map[string]any{"deliveryAccess": "SIGNED", "expectedPublicationGeneration": 3})
			err = s.personaResourceRequest(ctx, cred, "updateResource", realmUnaryRequestJSON{Path: map[string]any{"resourceId": "r1"}, Body: body}, &personaResource{})
			rc, ok := grpcerr.ExtractReasonCode(err)
			if !ok || rc != tc.reason || status.Code(err) != tc.status || calls.Load() != 1 || strings.Contains(err.Error(), "sensitive") {
				t.Fatalf("conflict: %v, attempts: %d", err, calls.Load())
			}
		})
	}
}
