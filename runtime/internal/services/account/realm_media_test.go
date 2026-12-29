package account

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestMediaUploadCapabilityIsExactAndDoesNotExposeAccountCredentials(t *testing.T) {
	request := realmUnaryRequestJSON{Body: json.RawMessage(`{"requestId":"r1","mimeType":"image/png","sizeBytes":100,"hashSha256":"` + strings.Repeat("a", 64) + `"}`)}
	original := map[string]any{"resourceId": "resource1", "requestId": "r1", "resourceType": "IMAGE", "status": "PENDING", "deliveryAccess": "SIGNED", "expiresIn": 300,
		"transport": map[string]any{"method": "PUT", "bodyKind": "BINARY", "contentType": "image/png"},
		"uploadUrl": "https://" + strings.Repeat("a", 32) + ".r2.cloudflarestorage.com/nimi-media-preview/staging/preview/resource1/intent1?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=" + time.Now().UTC().Format("20060102T150405Z") + "&X-Amz-Expires=300&X-Amz-Signature=" + strings.Repeat("b", 64)}
	check := func(value map[string]any) bool {
		body, _ := json.Marshal(value)
		return projectRealmMediaUpload("createImageDirectUpload", realmUnaryHTTPResult{status: 201, header: http.Header{"Content-Type": {"application/json"}}, body: body}, request).GetAccepted()
	}
	if !check(original) {
		t.Fatal("exact upload capability rejected")
	}
	for name, patch := range map[string]func(map[string]any){
		"account token":           func(x map[string]any) { x["accessToken"] = "secret" },
		"identity mismatch":       func(x map[string]any) { x["requestId"] = "another" },
		"ambiguous URL spelling":  func(x map[string]any) { x["uploadurl"] = x["uploadUrl"]; x["uploadUrl"] = "" },
		"default access mismatch": func(x map[string]any) { x["deliveryAccess"] = "PUBLIC" },
		"ambiguous expiry":        func(x map[string]any) { x["uploadUrl"] = x["uploadUrl"].(string) + "&X-Amz-Expires=1" },
		"original writable": func(x map[string]any) {
			x["uploadUrl"] = strings.Replace(x["uploadUrl"].(string), "/staging/preview/", "/originals/preview/", 1)
		},
		"remote destination": func(x map[string]any) {
			x["uploadUrl"] = strings.Replace(x["uploadUrl"].(string), ".r2.cloudflarestorage.com", ".attacker.test", 1)
		},
		"unbounded expiry": func(x map[string]any) { x["expiresIn"] = 7200 },
	} {
		t.Run(name, func(t *testing.T) {
			copy := map[string]any{}
			for key, value := range original {
				copy[key] = value
			}
			patch(copy)
			if check(copy) {
				t.Fatal("unbounded capability admitted")
			}
		})
	}
}

func TestInvokeRealmUnaryMediaPreparationMatchesRequestedOperation(t *testing.T) {
	for _, tc := range []struct {
		method, mime, kind, requested, returned string
		accepted                                bool
	}{
		{"Image", "image/png", "IMAGE", "PUBLIC", "PUBLIC", true},
		{"Image", "image/png", "IMAGE", "SIGNED", "PUBLIC", false},
		{"Video", "video/mp4", "VIDEO", "SIGNED", "SIGNED", true},
		{"Video", "video/mp4", "IMAGE", "SIGNED", "SIGNED", false},
		{"Audio", "audio/wav", "AUDIO", "SIGNED", "SIGNED", true},
		{"Audio", "video/mp4", "AUDIO", "SIGNED", "SIGNED", false},
	} {
		t.Run(tc.method+"/"+tc.kind+"/"+tc.returned, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"resourceId": "file", "requestId": "req", "resourceType": tc.kind, "status": "PENDING", "deliveryAccess": tc.returned, "expiresIn": 300,
					"transport": map[string]any{"method": "PUT", "bodyKind": "BINARY", "contentType": tc.mime},
					"uploadUrl": "https://" + strings.Repeat("a", 32) + ".r2.cloudflarestorage.com/media/staging/preview/file/intent?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=" + time.Now().UTC().Format("20060102T150405Z") + "&X-Amz-Expires=300&X-Amz-Signature=" + strings.Repeat("b", 64),
				})
			}))
			defer server.Close()
			s := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, s)
			destination := map[string]string{"kind": "profile", "objectId": "acct-1", "purpose": "avatar"}
			switch tc.method {
			case "Video":
				destination = map[string]string{"kind": "chat", "objectId": "chat", "operationId": "send", "purpose": "attachment"}
			case "Audio":
				destination = map[string]string{"kind": "persona", "objectId": "work", "purpose": "voiceSample"}
			}
			request, _ := json.Marshal(map[string]any{"body": map[string]any{
				"requestId": "req", "destination": destination, "mimeType": tc.mime, "sizeBytes": 100, "hashSha256": strings.Repeat("a", 64), "deliveryAccess": tc.requested,
			}})
			reply, err := s.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
				Caller: realmDesktopShellCaller(), MethodId: "create" + tc.method + "DirectUpload", RequestJson: string(request),
			})
			if err != nil || reply.GetAccepted() != tc.accepted || !tc.accepted && (reply.GetReasonCode() != runtimev1.ReasonCode_REALM_CONTRACT_INVALID ||
				reply.GetResponseJson() != "" || strings.Contains(reply.GetErrorMessage(), "X-Amz")) {
				t.Fatalf("unexpected upload result: %v, %v", reply.GetReasonCode(), err)
			}
		})
	}
}

func TestInvokeRealmUnaryMediaReceiptsBindOperationAndContent(t *testing.T) {
	const statusRequest = `{"path":{"requestId":"req"}}`
	const actionRequest = `{"path":{"resourceId":"file"},"body":{"requestId":"req"}}`
	hash := strings.Repeat("a", 64)
	for _, tc := range []struct {
		name, method           string
		status                 int
		state, phase, delivery string
		patch                  map[string]any
		accepted               bool
	}{
		{"processing", "getResourceUpload", 200, "PENDING", "QUEUED", "PROCESSING", nil, true},
		{"foreign account", "getResourceUpload", 200, "PENDING", "QUEUED", "PROCESSING", map[string]any{"controllerId": "other"}, false},
		{"other request", "getResourceUpload", 200, "PENDING", "QUEUED", "PROCESSING", map[string]any{"requestId": "other"}, false},
		{"ambiguous ID spelling", "getResourceUpload", 200, "PENDING", "QUEUED", "PROCESSING", map[string]any{"ID": "other"}, false},
		{"pending generation", "getResourceUpload", 200, "PENDING", "QUEUED", "PROCESSING", map[string]any{"publicationGeneration": 2}, false},
		{"claimed", "getResourceUpload", 200, "READY", "COMMITTED", "READY", nil, true},
		{"other hash", "getResourceUpload", 200, "READY", "COMMITTED", "READY", map[string]any{"hashSha256": strings.Repeat("b", 64)}, false},
		{"other publication", "getResourceUpload", 200, "READY", "COMMITTED", "READY", map[string]any{"delivery": map[string]any{"resourceId": "file", "contentVersion": hash, "publicationGeneration": 3, "policyVersion": "v2"}}, false},
		{"credential", "getResourceUpload", 200, "READY", "COMMITTED", "READY", map[string]any{"accessToken": "private"}, false},
		{"submitted", "finalizeResource", 202, "PENDING", "QUEUED", "PROCESSING", nil, true},
		{"not submitted", "finalizeResource", 202, "PENDING", "PREPARED", "PROCESSING", nil, false},
		{"wrong status", "finalizeResource", 200, "PENDING", "QUEUED", "PROCESSING", nil, false},
		{"other resource", "finalizeResource", 202, "PENDING", "QUEUED", "PROCESSING", map[string]any{"id": "other"}, false},
		{"wrong request", "finalizeResource", 202, "PENDING", "QUEUED", "PROCESSING", map[string]any{"requestId": "other"}, false},
		{"canceled", "cancelResourceUpload", 200, "FAILED", "CANCELED", "FAILED", nil, true},
		{"abandoned", "cancelResourceUpload", 200, "DELETED", "CANCELED", "REVOKING", nil, true},
		{"not canceled", "cancelResourceUpload", 200, "READY", "COMMITTED", "READY", nil, false},
		{"wrong canceled file", "cancelResourceUpload", 200, "FAILED", "CANCELED", "FAILED", map[string]any{"id": "other"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upload := map[string]any{"requestId": "req", "state": tc.phase, "expectedSize": 100, "expectedMime": "image/png", "expectedHash": hash, "expiresAt": time.Now().UTC().Add(time.Hour).Format(time.RFC3339)}
			receipt := map[string]any{
				"id": "file", "resourceType": "IMAGE", "status": tc.state, "controllerKind": "ACCOUNT", "controllerId": "acct-1", "deliveryAccess": "SIGNED",
				"worldId": nil, "sourceRef": nil, "hashSha256": nil, "mimeType": nil, "sizeBytes": nil,
				"width": nil, "height": nil, "durationSec": nil, "delivery": nil, "publicationGeneration": nil,
				"deliveryStatus": map[string]any{"state": tc.delivery, "upload": upload, "failureCode": nil, "revocationNotBefore": nil},
			}
			if tc.state == "READY" {
				receipt["sizeBytes"], receipt["mimeType"], receipt["hashSha256"], receipt["publicationGeneration"] = 100, "image/png", hash, 2
			}
			for key, value := range tc.patch {
				if key == "requestId" {
					upload[key] = value
				} else {
					receipt[key] = value
				}
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_ = json.NewEncoder(w).Encode(receipt)
			}))
			defer server.Close()
			s := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, s)
			request := actionRequest
			if tc.method == "getResourceUpload" {
				request = statusRequest
			}
			reply, err := s.InvokeRealmUnary(t.Context(), &runtimev1.InvokeRealmUnaryRequest{Caller: realmDesktopShellCaller(), MethodId: tc.method, RequestJson: request})
			if err != nil || reply.GetAccepted() != tc.accepted || !tc.accepted && (reply.GetReasonCode() != runtimev1.ReasonCode_REALM_CONTRACT_INVALID ||
				reply.GetResponseJson() != "" || strings.Contains(reply.GetErrorMessage(), "private")) {
				t.Fatalf("unexpected receipt %v, %v", reply.GetReasonCode(), err)
			}
		})
	}
}

func TestTypedStreamCapabilitiesDoNotDisableAccountCredentialScanning(t *testing.T) {
	now := time.Now().Unix()
	header, _ := json.Marshal(map[string]any{"alg": "RS256", "typ": "JWT", "kid": "key1"})
	claims, _ := json.Marshal(map[string]any{"sub": strings.Repeat("a", 32), "kid": "key1", "iat": now, "nbf": now - 30, "exp": now + 300})
	token := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims) + "." + strings.Repeat("s", 100)
	delivery := map[string]any{"resourceId": "resource1", "contentVersion": strings.Repeat("b", 64), "publicationGeneration": 1, "policyVersion": "v1", "images": []any{}, "previewUrl": nil, "originalUrl": nil, "expiresAt": time.Unix(now+300, 0).UTC().Format(time.RFC3339),
		"video": map[string]any{"hlsUrl": "https://videodelivery.net/" + token + "/manifest/video.m3u8", "dashUrl": "https://videodelivery.net/" + token + "/manifest/video.mpd", "posterUrl": "https://assets-preview.nimi.ai/m/resource1/poster.webp", "expiresAt": time.Unix(now+300, 0).UTC().Format(time.RFC3339)}}
	check := func(value any) error {
		body, _ := json.Marshal(value)
		return scanRealmBrokerResponseBodyForCredentials(body)
	}
	if err := check(map[string]any{"delivery": delivery}); err != nil {
		t.Fatalf("typed playback rejected: %v", err)
	}
	for _, body := range []any{map[string]any{"delivery": delivery, "accessToken": "secret"}, map[string]any{"metadata": delivery}, map[string]any{"caption": token}} {
		if check(body) == nil {
			t.Fatal("credential scanner bypass")
		}
	}
	video := delivery["video"].(map[string]any)
	video["hlsUrl"] = "https://attacker.test/" + token + "/manifest/video.m3u8"
	if check(map[string]any{"delivery": delivery}) == nil {
		t.Fatal("arbitrary token-bearing URL admitted")
	}
}
