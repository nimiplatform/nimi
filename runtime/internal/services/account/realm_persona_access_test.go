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
				"profile": map[string]any{"assets": map[string]any{"resourceRefs": []any{map[string]any{"refId": resource, "kind": "voiceSample"}}}},
				"worldId": "world-1", "contentRevision": 6, "contentHash": hash})
			return
		}
		if r.URL.Path != "/api/resources/personas/"+source+"/media/"+resource {
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		if r.Method == "PATCH" {
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 7 || body["expectedPublicationGeneration"] != float64(9) ||
				body["expectedAccess"] != "SIGNED" || body["baseContentRevision"] != float64(6) || body["baseContentHash"] != hash ||
				body["hashSha256"] != hash || body["role"] != "voiceSample" ||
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
		resourceRow := map[string]any{"id": resource, "sourceRef": nil,
			"controllerKind": "ACCOUNT", "controllerId": "acct-1", "resourceType": "AUDIO", "mimeType": "audio/wav",
			"status": "READY", "hashSha256": hash, "sizeBytes": 128 << 20, "deliveryAccess": access,
			"deliveryStatus": map[string]any{"state": state}}
		if state == "READY" {
			resourceRow["publicationGeneration"] = version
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
	if err != nil || !checked.Ready || checked.GetPublicationGeneration() != 10 || checked.GetSizeBytes() != 128<<20 || changes.Load() != 2 {
		t.Fatalf("new delivery: %v %v", checked, err)
	}
}

func TestPersonaAccessBindsEachResponseToTheReviewedMedia(t *testing.T) {
	hash := strings.Repeat("a", 64)
	for _, tc := range []struct {
		name     string
		step     int
		status   int
		override map[string]any
		expected codes.Code
	}{
		{"initial inspection requires 200", 1, 201, nil, codes.FailedPrecondition},
		{"write requires 200", 2, 202, nil, codes.FailedPrecondition},
		{"write changed account", 2, 200, map[string]any{"controllerId": "other"}, codes.FailedPrecondition},
		{"write changed source", 2, 200, map[string]any{"sourceRef": "other"}, codes.FailedPrecondition},
		{"write stale generation", 2, 200, map[string]any{"publicationGeneration": 1}, codes.FailedPrecondition},
		{"write skipped generation", 2, 200, map[string]any{"publicationGeneration": 3}, codes.FailedPrecondition},
		{"readback requires 200", 3, 202, nil, codes.FailedPrecondition},
		{"readback changed world", 3, 200, map[string]any{"worldId": "world"}, codes.Aborted},
		{"readback changed controller", 3, 200, map[string]any{"controllerKind": "WORLD", "controllerId": "world", "worldId": "world"}, codes.Aborted},
		{"readback changed source", 3, 200, map[string]any{"sourceRef": "other"}, codes.Aborted},
		{"readback later publication", 3, 200, map[string]any{"publicationGeneration": 4}, codes.Aborted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requests, writes atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/api/realm/core/persona-characters/by-id/persona":
					_ = json.NewEncoder(w).Encode(map[string]any{
						"id": "persona", "ownerAccountId": "acct-1", "visibility": "private", "worldId": "world",
						"contentHash": hash, "contentRevision": 0,
						"profile": map[string]any{"assets": map[string]any{"resourceRefs": []any{
							map[string]any{"refId": "voice", "kind": "voiceSample"},
						}}},
					})
				case "/api/realm/core/worlds/world":
					_ = json.NewEncoder(w).Encode(map[string]any{"id": "world", "creatorId": "acct-1"})
				case "/api/resources/personas/persona/media/voice":
					step := int(requests.Add(1))
					if r.Method == http.MethodPatch {
						writes.Add(1)
					}
					row := map[string]any{
						"id": "voice", "controllerKind": "ACCOUNT", "controllerId": "acct-1", "sourceRef": "studio",
						"status": "READY", "resourceType": "AUDIO", "mimeType": "audio/wav", "sizeBytes": 128 << 20, "hashSha256": hash,
						"deliveryAccess": "SIGNED", "deliveryStatus": map[string]any{"state": "READY"}, "publicationGeneration": 1,
					}
					if writes.Load() > 0 {
						row["deliveryAccess"], row["publicationGeneration"] = "PUBLIC", 2
					}
					if step == tc.step {
						for key, value := range tc.override {
							row[key] = value
						}
						w.WriteHeader(tc.status)
					}
					_ = json.NewEncoder(w).Encode(row)
				default:
					t.Errorf("unexpected operation %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			s := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, s)
			d := LocalAppCallerDecision{AccountID: "acct-1", RegisteredAppSubject: "app", AccountGeneration: s.accountGeneration}
			got, err := s.ChangeOwnedPersonaMediaAccess(t.Context(), d, &runtimev1.SetLocalAppPersonaMediaAccessRequest{
				PersonaCharacterId: "persona", BaseContentHash: hash, Role: "voiceSample", ResourceId: "voice",
				Sha256: "sha256:" + hash, ExpectedAccess: "SIGNED", DeliveryAccess: "PUBLIC", ExpectedPublicationGeneration: 1, Confirmed: true,
			}, func() error { return nil })
			if got != nil || status.Code(err) != tc.expected || int(requests.Load()) != tc.step || writes.Load() > 1 {
				t.Fatalf("receipt %v, error %v after %d media calls and %d writes", got, err, requests.Load(), writes.Load())
			}
		})
	}
}

func TestPersonaReferenceImageUsesExactDeclaredResource(t *testing.T) {
	var w personaWork
	if err := json.Unmarshal([]byte(`{"profile":{"assets":{"resourceRefs":[
		{"refId":"side","kind":"referenceImage","purpose":"full_body_turnaround"},
		{"refId":"front","kind":"image","purpose":"referenceImage"}
	]}}}`), &w); err != nil {
		t.Fatal(err)
	}
	if !w.declares("referenceImage", "side") || !w.declares("referenceImage", "front") ||
		w.declares("referenceImage", "other") || w.declares("avatar", "side") {
		t.Fatal("a reference slot changed the selected role or resource")
	}
}

func TestPersonaWorldSampleCustodyAndReceiptBudget(t *testing.T) {
	const persona = "persona"
	const resource = "voice"
	const mediaPath = "/api/resources/personas/persona/media/voice"
	hash := strings.Repeat("d", 64)
	var size, messageSize atomic.Int64
	var foreign, replaceID atomic.Bool
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/realm/core/persona-characters/by-id/persona":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": persona, "ownerAccountId": "acct-1", "visibility": "private", "worldId": "world",
				"contentHash": hash, "contentRevision": 0,
				"profile": map[string]any{"assets": map[string]any{"resourceRefs": []any{
					map[string]any{"refId": resource, "kind": "audio", "purpose": "voiceSample"},
				}}},
			})
		case "/api/realm/core/worlds/world":
			creator := "acct-1"
			if foreign.Load() {
				creator = "other"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "world", "creatorId": creator})
		case mediaPath:
			if r.URL.Query().Get("baseContentRevision") != "0" {
				t.Error("zero revision omitted")
			}
			id := resource
			if replaceID.Load() {
				id = "another-voice"
			}
			payload, _ := json.Marshal(map[string]any{
				"id": id, "worldId": "world", "controllerKind": "WORLD", "controllerId": "world",
				"status": "READY", "resourceType": "AUDIO", "mimeType": "audio/wav", "sizeBytes": size.Load(), "hashSha256": hash,
				"deliveryAccess": "SIGNED", "deliveryStatus": map[string]any{"state": "READY"}, "publicationGeneration": 1,
			})
			_, _ = w.Write(payload)
			if padding := int(messageSize.Load()) - len(payload); padding > 0 {
				_, _ = w.Write([]byte(strings.Repeat(" ", padding)))
			}
		default:
			t.Errorf("unexpected operation %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	s := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, s)
	d := LocalAppCallerDecision{AccountID: "acct-1", RegisteredAppSubject: "app", AccountGeneration: s.accountGeneration}
	inspect := func() (*runtimev1.LocalAppPersonaMediaReceipt, error) {
		return s.InspectOwnedPersonaMedia(context.Background(), d, &runtimev1.InspectLocalAppPersonaMediaRequest{
			PersonaCharacterId: persona, BaseContentHash: hash, ResourceId: resource, Role: "voiceSample",
		}, func() error { return nil })
	}
	for _, bytes := range []int64{32<<20 + 1, 128 << 20, 128<<20 + 1} {
		size.Store(bytes)
		r, err := inspect()
		if bytes > 128<<20 {
			if err == nil {
				t.Fatal("accepted oversize Realm sample")
			}
		} else if err != nil || !r.GetReady() || int64(r.SizeBytes) != bytes {
			t.Fatalf("authorized sample %d: %v %v", bytes, r, err)
		}
	}
	size.Store(128 << 20)
	for _, budget := range []int64{1 << 20, 1<<20 + 1} {
		messageSize.Store(budget)
		_, err := inspect()
		if (err == nil) != (budget == 1<<20) {
			t.Fatalf("unexpected receipt limit %d: %v", budget, err)
		}
	}
	messageSize.Store(0)
	foreign.Store(true)
	if _, err := inspect(); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("foreign world: %v", err)
	}
	foreign.Store(false)
	replaceID.Store(true)
	if _, err := inspect(); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("same digest, different media: %v", err)
	}
	before := calls.Load()
	d.AccountGeneration++
	if _, err := inspect(); status.Code(err) != codes.PermissionDenied || calls.Load() != before {
		t.Fatalf("account switch: %v", err)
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
			err = s.personaResourceRequest(ctx, cred, "changePersonaMediaAccess", realmUnaryRequestJSON{Path: map[string]any{"personaCharacterId": "p1", "resourceId": "r1"}, Body: body}, &personaResource{})
			rc, ok := grpcerr.ExtractReasonCode(err)
			if !ok || rc != tc.reason || status.Code(err) != tc.status || calls.Load() != 1 || strings.Contains(err.Error(), "sensitive") {
				t.Fatalf("conflict: %v, attempts: %d", err, calls.Load())
			}
		})
	}
}
