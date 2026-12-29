package account

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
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

func TestPersonaExistingCoverReceiptFormats(t *testing.T) {
	generation := int32(1)
	r := personaResource{
		ID: "cover", Status: "READY", ResourceType: "IMAGE", DeliveryAccess: "PUBLIC",
		SizeBytes: 2048, HashSHA256: strings.Repeat("a", 64), PublicationGeneration: &generation,
	}
	r.DeliveryStatus.State = "READY"
	for _, mime := range []string{"image/avif", "image/svg+xml", "image/bmp", "audio/wav"} {
		r.MimeType = mime
		got, err := r.receipt("profileCover")
		if mime == "image/avif" || mime == "image/svg+xml" {
			if err != nil || !got.GetReady() || got.MediaType != mime {
				t.Errorf("%s: %v, %v", mime, got, err)
			}
		} else if err == nil {
			t.Errorf("unexpected cover type: %s", mime)
		}
	}
}

func TestPersonaResourcePrivateTransferAndPendingRead(t *testing.T) {
	for _, tt := range []struct{ role, mime, kind, category string }{
		{"portrait", "image/png", "IMAGE", "images"},
		{"avatar", "image/png", "IMAGE", "images"},
		{"referenceImage", "image/jpeg", "IMAGE", "images"},
		{"profileCover", "image/webp", "IMAGE", "images"},
		{"voiceSample", "audio/wav", "AUDIO", "audio"},
	} {
		t.Run(tt.role, func(t *testing.T) {
			file := []byte("only the reviewed file is sent")
			sha := sha256.Sum256(file)
			digest := hex.EncodeToString(sha[:])
			base := strings.Repeat("b", 64)
			req := &runtimev1.StoreLocalAppPersonaMediaRequest{RequestId: "request-1", Action: "prepare", BaseContentRevision: 3, PersonaCharacterId: "persona-1",
				BaseContentHash: base, Role: tt.role, MediaType: tt.mime, SizeBytes: uint32(len(file)), Sha256: "sha256:" + digest}
			var uploads, policyChanges, uncertainWrites, resourceReads atomic.Int32
			var loseReply atomic.Bool
			var access atomic.Value
			access.Store("SIGNED")
			var phase atomic.Value
			phase.Store("PREPARED")
			var expired atomic.Bool
			var wrongPurpose atomic.Bool
			var finalized atomic.Int32
			var foreign atomic.Bool
			var wrongHash atomic.Bool
			var wrongRole atomic.Bool
			var controller atomic.Value
			controller.Store("acct-1")
			revision := uint32(3)
			work := personaWork{ID: "persona-1", ContentHash: base, ContentRevision: &revision}
			binding := personaAssetBinding("app-studio", work, tt.role, digest)
			requestID := personaUploadID(binding, req.RequestId)
			var preparations, cancellations atomic.Int32
			var losePreparation atomic.Bool
			var invalidDestination, unsubmitted atomic.Bool
			const mediaPath = "/api/resources/personas/persona-1/media/private-1"
			uploadPath := "/api/resources/uploads/" + requestID
			var server *httptest.Server
			server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				encode := func(v any) {
					if err := json.NewEncoder(w).Encode(v); err != nil {
						t.Error(err)
					}
				}
				if r.URL.Path == "/media/staging/preview/private-1/intent" {
					if r.Method != http.MethodPut || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" ||
						r.Header.Get("Content-Type") != tt.mime {
						t.Error("upload received non-binary or authenticated transport")
					}
					got, err := io.ReadAll(r.Body)
					if err != nil || string(got) != string(file) {
						t.Error("altered file bytes")
					}
					uploads.Add(1)
					return
				}
				if r.Header.Get("Authorization") == "" {
					t.Error("Account owner did not mediate Realm request")
				}
				switch r.URL.Path {
				case "/api/realm/core/persona-characters/by-id/persona-1":
					owner := "acct-1"
					if foreign.Load() {
						owner = "acct-2"
					}
					encode(map[string]any{"id": "persona-1", "worldId": "world-1", "contentRevision": 3, "visibility": "private", "ownerAccountId": owner, "contentHash": base})
				case "/api/resources/" + tt.category + "/direct-upload":
					var b map[string]any
					if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
						t.Error(err)
						return
					}
					if _, supplied := b["expectedPublicationGeneration"]; supplied {
						t.Error("initial upload contains access condition")
					}
					dest, ok := b["destination"].(map[string]any)
					if !ok || dest["kind"] != "persona" || dest["objectId"] != req.PersonaCharacterId || dest["purpose"] != tt.role {
						t.Error("missing persona destination")
					}
					if b["deliveryAccess"] != "SIGNED" || b["hashSha256"] != digest || b["sourceRef"] != binding || b["requestId"] != requestID {
						t.Error("missing owner/resource identity")
					}
					preparations.Add(1)
					if losePreparation.Load() {
						w.WriteHeader(http.StatusBadGateway)
						return
					}
					w.WriteHeader(http.StatusCreated)
					destination := "https://" + strings.Repeat("a", 32) + ".r2.cloudflarestorage.com/media/staging/preview/private-1/intent?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=" + time.Now().UTC().Format("20060102T150405Z") + "&X-Amz-Expires=300&X-Amz-Signature=" + strings.Repeat("b", 64)
					if invalidDestination.Load() {
						destination = server.URL + "/media/staging/preview/private-1/intent?signature=test-value"
					}
					encode(map[string]any{"resourceId": "private-1", "status": "PENDING", "requestId": b["requestId"], "resourceType": tt.kind,
						"deliveryAccess": "SIGNED", "expiresIn": 300, "uploadUrl": destination, "transport": map[string]any{"contentType": tt.mime, "method": "PUT", "bodyKind": "BINARY"}})
				case "/api/resources/private-1/finalize", uploadPath, mediaPath, "/api/resources/private-1/cancel-upload":
					if r.Method == "GET" {
						resourceReads.Add(1)
						query := r.URL.Query()
						if r.URL.Path == uploadPath {
							if len(query) != 0 {
								t.Error("upload lookup must use only the exact key")
							}
							if preparations.Load() == 0 {
								http.NotFound(w, r)
								return
							}
						} else if r.URL.Path != mediaPath || len(query) != 3 || query.Get("role") != tt.role ||
							query.Get("baseContentHash") != base || query.Get("baseContentRevision") != "3" {
							t.Error("inspection drifted from the reviewed edition")
						}
					}
					if r.Method == "PATCH" {
						var update map[string]any
						if r.URL.Path != mediaPath || json.NewDecoder(r.Body).Decode(&update) != nil || len(update) != 7 ||
							update["baseContentHash"] != base || update["baseContentRevision"] != float64(3) ||
							update["hashSha256"] != digest || update["role"] != tt.role || update["expectedAccess"] != access.Load() ||
							update["expectedPublicationGeneration"] != float64(1+policyChanges.Load()) || update["deliveryAccess"] == "" {
							t.Error("invalid policy edit")
							return
						}
						if loseReply.Load() {
							if uncertainWrites.Add(1) == 2 {
								policyChanges.Add(1)
								access.Store(update["deliveryAccess"].(string))
							}
							w.WriteHeader(http.StatusBadGateway)
							return
						}
						policyChanges.Add(1)
						access.Store(update["deliveryAccess"].(string))
					}
					if r.Method == "POST" {
						var b map[string]any
						if err := json.NewDecoder(r.Body).Decode(&b); err != nil || b["requestId"] != requestID {
							t.Error("unexpected upload identity")
						}
						if strings.HasSuffix(r.URL.Path, "/finalize") {
							if !unsubmitted.Load() {
								phase.Store("QUEUED")
								finalized.Add(1)
							}
							w.WriteHeader(http.StatusAccepted)
						} else {
							cancellations.Add(1)
							phase.Store("CANCELED")
						}
					}
					ready := phase.Load() == "COMMITTED"
					source := binding
					if wrongRole.Load() {
						source = personaAssetBinding("another-app", work, tt.role, digest)
					}
					response := map[string]any{"id": "private-1", "sourceRef": source, "deliveryAccess": access.Load(), "resourceType": tt.kind,
						"controllerKind": "ACCOUNT", "controllerId": controller.Load(), "status": "PENDING"}
					deadline := time.Now().Add(time.Hour)
					if expired.Load() {
						deadline = time.Now().Add(-time.Hour)
					}
					upload := map[string]any{"state": phase.Load(), "expectedSize": len(file), "expectedHash": digest, "expectedMime": tt.mime, "requestId": requestID, "expiresAt": deadline.UTC().Format(time.RFC3339)}
					ds := map[string]any{"state": "PROCESSING", "upload": upload}
					response["deliveryStatus"] = ds
					if phase.Load() == "CANCELED" {
						response["status"] = "DELETED"
						ds["state"] = "REVOKED"
					}
					if ready {
						hash := digest
						if wrongHash.Load() {
							hash = strings.Repeat("1", 64)
						}
						response["status"] = "READY"
						response["hashSha256"] = hash
						response["mimeType"] = tt.mime
						response["sizeBytes"] = len(file)
						ds["state"] = "READY"
						response["publicationGeneration"] = 1 + policyChanges.Load()
						if r.URL.Path == mediaPath {
							encode(response)
							return
						}
						usage := "detail"
						if tt.role == "avatar" {
							usage = "avatar"
						}
						if wrongPurpose.Load() {
							usage = "other"
						}
						preview := "https://assets.example.test/audio-preview.mp3"
						if wrongPurpose.Load() {
							preview = ""
						}
						response["delivery"] = map[string]any{"resourceId": "private-1", "publicationGeneration": 1 + policyChanges.Load(), "contentVersion": hash, "policyVersion": "v2",
							"previewUrl": preview, "originalUrl": nil, "video": nil, "images": []any{map[string]any{"purpose": usage, "families": []any{map[string]any{"mimeType": "image/webp", "sources": []any{
								map[string]any{"url": "https://assets.example.test/art.webp", "width": 960, "height": 960, "mimeType": "image/webp"},
							}}}}}}
					}
					encode(response)
				default:
					t.Errorf("unexpected operation %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			svc := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, svc)
			svc.realmHTTP = server.Client()
			decision := LocalAppCallerDecision{AccountID: "acct-1", RegisteredAppSubject: "app-studio", AccountGeneration: svc.accountGeneration}
			ctx := context.Background()
			check := func() error { return nil }
			transfer := func() (*runtimev1.LocalAppPersonaMediaReceipt, error) {
				return svc.StoreOwnedPersonaMedia(ctx, decision, req, file, check)
			}
			foreign.Store(true)
			if _, err := transfer(); status.Code(err) != codes.PermissionDenied || uploads.Load() != 0 {
				t.Fatalf("foreign transfer: %v", err)
			}
			foreign.Store(false)
			req.BaseContentHash = strings.Repeat("e", 64)
			_, staleErr := transfer()
			if reason, _ := grpcerr.ExtractReasonCode(staleErr); reason != runtimev1.ReasonCode_REALM_CONFLICT || status.Code(staleErr) != codes.Aborted || uploads.Load() != 0 {
				t.Fatalf("stale transfer: %v", staleErr)
			}
			req.BaseContentHash = base
			lost := 0
			_, err := svc.StoreOwnedPersonaMedia(ctx, decision, req, file, func() error {
				lost++
				if lost == 3 {
					return status.Error(codes.PermissionDenied, "revoked")
				}
				return nil
			})
			if status.Code(err) != codes.PermissionDenied || uploads.Load() != 0 {
				t.Fatalf("revoked transfer: %v", err)
			}
			losePreparation.Store(true)
			if _, err := transfer(); status.Code(err) != codes.Unavailable || preparations.Load() != 1 {
				t.Fatalf("uncertain preparation replayed: %v", err)
			}
			// A new Runtime observes only the account and exact request.
			svc = newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, svc)
			svc.realmHTTP = &http.Client{Transport: accountRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method == http.MethodPut {
					r = r.Clone(r.Context())
					r.URL.Host = server.Listener.Addr().String()
				}
				return server.Client().Transport.RoundTrip(r)
			})}
			decision.AccountGeneration = svc.accountGeneration
			losePreparation.Store(false)
			pending, err := transfer()
			if err != nil || pending.GetReady() || pending.GetResourceId() != "private-1" {
				t.Fatalf("pending transfer = %v err=%v", pending, err)
			}
			if uploads.Load() != 0 || pending.UploadState != "PREPARED" {
				t.Fatal("preparation sent bytes")
			}
			again, err := transfer()
			if err != nil || again.ResourceId != pending.ResourceId || uploads.Load() != 0 || preparations.Load() != 1 {
				t.Fatal("lost preparation not recoverable")
			}
			req.ResourceId = pending.ResourceId
			req.Action = "upload"
			access.Store("PUBLIC")
			if _, err := transfer(); err == nil || uploads.Load() != 0 {
				t.Fatal("unexpected public staging accepted")
			}
			req.Action = "status"
			if _, err := transfer(); err == nil {
				t.Fatal("public staging receipt returned")
			}
			access.Store("SIGNED")
			req.Action = "upload"
			expired.Store(true)
			_, expiredErr := transfer()
			if reason, _ := grpcerr.ExtractReasonCode(expiredErr); reason != runtimev1.ReasonCode_REALM_CONFLICT || status.Code(expiredErr) != codes.FailedPrecondition || uploads.Load() != 0 {
				t.Fatalf("expired PUT: %v", expiredErr)
			}
			expired.Store(false)
			invalidDestination.Store(true)
			if _, err := transfer(); err == nil || uploads.Load() != 0 {
				t.Fatal("managed bytes sent outside the admitted staging destination")
			}
			invalidDestination.Store(false)
			staged, err := transfer()
			if err != nil || !staged.PutConfirmed || uploads.Load() != 1 {
				t.Fatalf("put: %v %v", staged, err)
			}
			req.Action = "finalize"
			unsubmitted.Store(true)
			if _, err := transfer(); err == nil {
				t.Fatal("finalization returned a still-prepared upload")
			}
			unsubmitted.Store(false)
			queued, err := transfer()
			if err != nil || queued.UploadState != "QUEUED" || queued.Ready {
				t.Fatalf("queue: %v %v", queued, err)
			}
			req.Action = "upload"
			for _, state := range []string{"QUEUED", "FREEZING", "PROCESSING"} {
				phase.Store(state)
				waiting, err := transfer()
				if err != nil || waiting.UploadState != state || waiting.Ready || uploads.Load() != 1 {
					t.Fatalf("unexpected transfer %s %v", state, err)
				}
			}
			phase.Store("COMMITTED")
			req.Action = "status"
			wrongPurpose.Store(true)
			if receipt, err := transfer(); err != nil || receipt.Ready {
				t.Fatalf("missing rendition accepted: %v %v", receipt, err)
			}
			wrongPurpose.Store(false)
			req.BaseContentRevision = 2
			if _, err := transfer(); status.Code(err) != codes.Aborted {
				t.Fatalf("same hash, older revision accepted: %v", err)
			}
			req.BaseContentRevision = 3
			foreign.Store(true)
			if _, err := transfer(); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("former owner read a receipt: %v", err)
			}
			foreign.Store(false)
			req.BaseContentHash = strings.Repeat("e", 64)
			if _, err := transfer(); status.Code(err) != codes.Aborted {
				t.Fatalf("receipt accepted after a source edit: %v", err)
			}
			req.BaseContentHash = base
			done, err := transfer()
			if err != nil || !done.GetReady() || done.GetSha256() != req.Sha256 || uploads.Load() != 1 || finalized.Load() != 1 {
				t.Fatalf("verified transfer = %v err=%v, uploads=%d finalizations=%d", done, err, uploads.Load(), finalized.Load())
			}
			change := &runtimev1.SetLocalAppPersonaMediaAccessRequest{PersonaCharacterId: req.PersonaCharacterId, BaseContentHash: base, BaseContentRevision: 3, ResourceId: req.ResourceId, Role: tt.role, Sha256: req.Sha256, ExpectedAccess: "SIGNED", DeliveryAccess: "PUBLIC", ExpectedPublicationGeneration: done.GetPublicationGeneration()}
			edit := func() (*runtimev1.LocalAppPersonaMediaReceipt, error) {
				return svc.ChangeOwnedPersonaMediaAccess(ctx, decision, change, check)
			}
			if _, err := edit(); err == nil || policyChanges.Load() != 0 {
				t.Fatal("published without approval")
			}
			change.Confirmed = true
			if change.ExpectedPublicationGeneration != 1 {
				t.Fatal("missing reviewed generation")
			}
			for _, invalid := range []int32{0, -1} {
				change.ExpectedPublicationGeneration = invalid
				if _, err := edit(); status.Code(err) != codes.InvalidArgument || policyChanges.Load() != 0 {
					t.Fatal("allowed invalid generation")
				}
			}
			change.ExpectedPublicationGeneration = done.GetPublicationGeneration()
			change.Sha256 = "sha256:" + strings.Repeat("f", 64)
			if _, err := edit(); err == nil || policyChanges.Load() != 0 {
				t.Fatal("stale approval accepted")
			}
			change.Sha256 = req.Sha256
			published, err := edit()
			if err != nil || published.DeliveryAccess != "PUBLIC" || !published.Ready {
				t.Fatalf("public: %v %v", published, err)
			}
			if _, err := edit(); status.Code(err) != codes.Aborted || policyChanges.Load() != 1 {
				t.Fatalf("replayed policy: %v", err)
			}
			change.DeliveryAccess = "SIGNED"
			change.ExpectedAccess = "PUBLIC"
			if _, err := edit(); status.Code(err) != codes.Aborted || policyChanges.Load() != 1 {
				t.Fatal("stale restriction used latest generation")
			}
			change.ExpectedPublicationGeneration = published.GetPublicationGeneration()
			restricted, err := edit()
			if err != nil || restricted.DeliveryAccess != "SIGNED" || policyChanges.Load() != 2 {
				t.Fatalf("restrict: %v", err)
			}
			if restricted.GetPublicationGeneration() != 3 {
				t.Fatal("third generation missing")
			}
			change.ExpectedPublicationGeneration = done.GetPublicationGeneration()
			change.ExpectedAccess = "SIGNED"
			for _, target := range []string{"PUBLIC", "SIGNED"} {
				change.DeliveryAccess = target
				if _, err := edit(); status.Code(err) != codes.Aborted || policyChanges.Load() != 2 {
					t.Fatal("stale generation after SIGNED -> PUBLIC -> SIGNED admitted")
				}
			}
			// A gateway may lose the PATCH response either before or after
			// the change. Only a fresh delivery can confirm the new policy.
			loseReply.Store(true)
			change.ExpectedPublicationGeneration = restricted.GetPublicationGeneration()
			change.DeliveryAccess = "PUBLIC"
			reads := resourceReads.Load()
			if _, err := edit(); status.Code(err) != codes.Unavailable || uncertainWrites.Load() != 1 || resourceReads.Load() != reads+2 {
				t.Fatalf("unconfirmed change: %v, writes=%d reads=%d", err, uncertainWrites.Load(), resourceReads.Load()-reads)
			}
			observed, err := edit()
			if err != nil || observed.GetPublicationGeneration() != 4 || observed.DeliveryAccess != "PUBLIC" || uncertainWrites.Load() != 2 {
				t.Fatalf("lost access receipt: %v %v, writes=%d", observed, err, uncertainWrites.Load())
			}
			req.Action = "cancel"
			canceled, err := transfer()
			if err != nil || canceled.UploadState != "CANCELED" || canceled.Ready || canceled.PublicationGeneration != nil {
				t.Fatalf("cancel: %v", err)
			}
			if _, err := transfer(); err != nil || cancellations.Load() != 1 {
				t.Fatal("replayed cancellation")
			}
			access.Store("SIGNED")
			phase.Store("COMMITTED")
			req.Action = "status"
			wrongHash.Store(true)
			if _, err = transfer(); err == nil {
				t.Fatal("wrong content accepted")
			}
			wrongHash.Store(false)
			wrongRole.Store(true)
			if _, err = transfer(); err == nil {
				t.Fatal("wrong Persona accepted")
			}
			wrongRole.Store(false)
			controller.Store("other")
			if _, err = transfer(); err == nil {
				t.Fatal("foreign receipt accepted")
			}
		})
	}
}
