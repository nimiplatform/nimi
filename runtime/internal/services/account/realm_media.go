package account

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/realmmedia"
)

var mediaIdentifier = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var mediaHex32 = regexp.MustCompile(`^[a-f0-9]{32}$`)
var mediaHex64 = regexp.MustCompile(`^[a-f0-9]{64}$`)

type realmMediaUploadSession struct {
	ResourceID, ResourceType, RequestID, UploadURL, Status, DeliveryAccess string
	Transport                                                              struct{ Method, BodyKind, ContentType string }
	ExpiresIn                                                              int
}

// The broker forwards the original JSON. Go's struct decoder also matches
// case variants, whereas JavaScript reads only the exact wire names.
func mediaObject(raw json.RawMessage, fields ...string) map[string]json.RawMessage {
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil || len(object) != len(fields) {
		return nil
	}
	for _, field := range fields {
		if _, present := object[field]; !present {
			return nil
		}
	}
	return object
}

// @nimi-authority: rule.nimi.sdks.realm-consumer.media-capabilities
func projectRealmMediaUpload(methodID string, result realmUnaryHTTPResult, request realmUnaryRequestJSON) *runtimev1.InvokeRealmUnaryResponse {
	projected := projectRealmUnaryHTTPResult(result)
	if !projected.GetAccepted() {
		return projected
	}
	invalid := func() *runtimev1.InvokeRealmUnaryResponse {
		return realmUnaryFailure(runtimev1.ReasonCode_REALM_CONTRACT_INVALID, runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_CONTRACT_FAILED, "Realm media upload capability is invalid", result.status)
	}
	var response realmMediaUploadSession
	session := mediaObject(result.body, "resourceId", "resourceType", "requestId", "uploadUrl", "transport", "expiresIn", "status", "deliveryAccess")
	var input map[string]any
	if mediaObject(session["transport"], "method", "bodyKind", "contentType") == nil ||
		json.Unmarshal(result.body, &response) != nil || json.Unmarshal(request.Body, &input) != nil {
		return invalid()
	}
	var kind string
	switch methodID {
	case "createImageDirectUpload":
		kind = "IMAGE"
	case "createVideoDirectUpload":
		kind = "VIDEO"
	case "createAudioDirectUpload":
		kind = "AUDIO"
	default:
		return invalid()
	}
	access, _ := input["deliveryAccess"].(string)
	if _, supplied := input["deliveryAccess"]; !supplied {
		access = "SIGNED"
	}
	requestID, _ := input["requestId"].(string)
	mime, _ := input["mimeType"].(string)
	size, sizeOK := input["sizeBytes"].(float64)
	hash, _ := input["hashSha256"].(string)
	if result.status != http.StatusCreated || !response.validFor(requestID, kind, mime, access) ||
		!sizeOK || size <= 0 || size > 2147483647 || size != float64(int64(size)) || !mediaHex64.MatchString(hash) {
		return invalid()
	}
	return projected
}

// Both the desktop broker and Runtime's private Persona PUT consume the same
// single-resource staging capability.
func (response realmMediaUploadSession) validFor(requestID, kind, mime, access string) bool {
	if response.Status != "PENDING" || !mediaIdentifier.MatchString(response.RequestID) ||
		response.RequestID != requestID || !mediaIdentifier.MatchString(response.ResourceID) ||
		response.ResourceType != kind || response.DeliveryAccess != access || !oneOfText(access, "PUBLIC", "SIGNED") ||
		response.Transport.Method != "PUT" || response.Transport.BodyKind != "BINARY" ||
		response.Transport.ContentType != mime || !mediaUploadMIME(kind, mime) ||
		response.ExpiresIn < 1 || response.ExpiresIn > 3600 {
		return false
	}
	destination, err := url.Parse(response.UploadURL)
	if err != nil || destination.Scheme != "https" || destination.User != nil || destination.Port() != "" || destination.Fragment != "" || destination.RawPath != "" {
		return false
	}
	account := strings.TrimSuffix(destination.Hostname(), ".r2.cloudflarestorage.com")
	parts := strings.Split(strings.TrimPrefix(destination.Path, "/"), "/")
	if !strings.HasSuffix(destination.Hostname(), ".r2.cloudflarestorage.com") || !mediaHex32.MatchString(account) ||
		len(parts) != 5 || !mediaIdentifier.MatchString(parts[0]) || parts[1] != "staging" ||
		!oneOfText(parts[2], "preview", "production") || parts[3] != response.ResourceID || !mediaIdentifier.MatchString(parts[4]) {
		return false
	}
	query, err := url.ParseQuery(destination.RawQuery)
	if err != nil {
		return false
	}
	for _, key := range []string{"X-Amz-Expires", "X-Amz-Date", "X-Amz-Algorithm", "X-Amz-Signature"} {
		if len(query[key]) != 1 {
			return false
		}
	}
	expiry, err := strconv.Atoi(query.Get("X-Amz-Expires"))
	issued, dateErr := time.Parse("20060102T150405Z", query.Get("X-Amz-Date"))
	now := time.Now()
	return err == nil && dateErr == nil && expiry == response.ExpiresIn &&
		query.Get("X-Amz-Algorithm") == "AWS4-HMAC-SHA256" && mediaHex64.MatchString(query.Get("X-Amz-Signature")) &&
		!issued.After(now.Add(30*time.Second)) && now.Before(issued.Add(time.Duration(expiry)*time.Second))
}

func mediaUploadMIME(kind, contentType string) bool {
	switch kind {
	case "IMAGE":
		return oneOfText(contentType, "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml")
	case "VIDEO":
		return oneOfText(contentType, "video/mp4", "video/quicktime", "video/webm", "video/ogg")
	case "AUDIO":
		return oneOfText(contentType, "audio/wav", "audio/mpeg", "audio/flac", "audio/ogg", "audio/mp4", "audio/webm")
	}
	return false
}

func validUploadState(status, delivery, upload string) bool {
	switch upload {
	case "PREPARED", "QUEUED", "FREEZING", "PROCESSING":
		return status == "PENDING" && delivery == "PROCESSING"
	case "COMMITTED":
		return oneOfText(status, "READY", "DELETED") && oneOfText(delivery, "READY", "PUBLISHING", "REVOKING", "REVOKED", "UNAVAILABLE")
	case "FAILED", "CANCELED":
		return oneOfText(status, "FAILED", "DELETED") && oneOfText(delivery, "FAILED", "REVOKING", "REVOKED", "UNAVAILABLE")
	default:
		return false
	}
}

// The broker has only the request key on recovery. The SDK additionally
// compares the receipt with the persisted file facts from the original PUT.
func projectRealmUploadReceipt(methodID string, result realmUnaryHTTPResult, request realmUnaryRequestJSON, accountID string) *runtimev1.InvokeRealmUnaryResponse {
	projected := projectRealmUnaryHTTPResult(result)
	if !projected.GetAccepted() {
		return projected
	}
	invalid := func() *runtimev1.InvokeRealmUnaryResponse {
		return realmUnaryFailure(runtimev1.ReasonCode_REALM_CONTRACT_INVALID, runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_CONTRACT_FAILED, "Realm media receipt does not match this upload", result.status)
	}
	var receipt struct {
		ID, ResourceType, Status, ControllerKind, ControllerID, WorldID, SourceRef string
		HashSHA256, MimeType, DeliveryAccess                                       string
		SizeBytes                                                                  int64
		Width, Height                                                              int
		DurationSec                                                                float64
		DeliveryStatus                                                             struct {
			State, FailureCode, RevocationNotBefore string
			Upload                                  struct {
				RequestID, State, ExpectedHash, ExpectedMime, ExpiresAt string
				ExpectedSize                                            int64
			}
		}
		PublicationGeneration *int32
		Delivery              json.RawMessage
	}
	object := mediaObject(result.body, "id", "resourceType", "status", "controllerKind", "controllerId", "worldId",
		"sourceRef", "hashSha256", "mimeType", "sizeBytes", "deliveryAccess", "deliveryStatus", "publicationGeneration",
		"width", "height", "durationSec", "delivery")
	deliveryStatus := mediaObject(object["deliveryStatus"], "state", "failureCode", "revocationNotBefore", "upload")
	if mediaObject(deliveryStatus["upload"], "requestId", "state", "expectedHash", "expectedMime", "expectedSize", "expiresAt") == nil ||
		json.Unmarshal(result.body, &receipt) != nil || !mediaIdentifier.MatchString(receipt.ID) || !oneOfText(receipt.DeliveryAccess, "SIGNED", "PUBLIC") {
		return invalid()
	}
	switch receipt.ControllerKind {
	case "ACCOUNT":
		if receipt.ControllerID != accountID {
			return invalid()
		}
	case "WORLD":
		if receipt.WorldID == "" || receipt.ControllerID != receipt.WorldID {
			return invalid()
		}
	default:
		return invalid()
	}
	upload := receipt.DeliveryStatus.Upload
	if !mediaIdentifier.MatchString(upload.RequestID) || !mediaUploadMIME(receipt.ResourceType, upload.ExpectedMime) ||
		!mediaHex64.MatchString(upload.ExpectedHash) || upload.ExpectedSize <= 0 || upload.ExpectedSize > 2147483647 {
		return invalid()
	}
	if _, err := time.Parse(time.RFC3339Nano, upload.ExpiresAt); err != nil {
		return invalid()
	}
	switch methodID {
	case "getResourceUpload":
		if result.status != http.StatusOK || request.Path["requestId"] != upload.RequestID {
			return invalid()
		}
	case "finalizeResource", "cancelResourceUpload":
		var body struct{ RequestID string }
		if request.Path["resourceId"] != receipt.ID || json.Unmarshal(request.Body, &body) != nil || body.RequestID != upload.RequestID {
			return invalid()
		}
		if methodID == "finalizeResource" {
			if result.status != http.StatusAccepted || upload.State == "PREPARED" {
				return invalid()
			}
		} else if result.status != http.StatusOK || upload.State != "CANCELED" {
			return invalid()
		}
	default:
		return invalid()
	}
	state := receipt.DeliveryStatus.State
	if !validUploadState(receipt.Status, state, upload.State) || upload.State == "COMMITTED" &&
		(receipt.HashSHA256 != upload.ExpectedHash || receipt.MimeType != upload.ExpectedMime || receipt.SizeBytes != upload.ExpectedSize) {
		return invalid()
	}
	delivery, err := realmmedia.Decode(receipt.Delivery)
	if err != nil {
		return invalid()
	}
	if state == "READY" {
		if receipt.Status != "READY" || receipt.PublicationGeneration == nil || *receipt.PublicationGeneration <= 0 ||
			delivery != nil && (delivery.ResourceId != receipt.ID || delivery.ContentVersion != receipt.HashSHA256 || delivery.PublicationGeneration != *receipt.PublicationGeneration) {
			return invalid()
		}
	} else if receipt.PublicationGeneration != nil || delivery != nil {
		return invalid()
	}
	return projected
}

// Only the two typed Stream playback URL fields can contain a JWT-shaped value.
// User-authored metadata and other fields continue through the credential scanner.
func scanRealmMediaDescriptor(value map[string]any) (bool, bool) {
	id, _ := value["resourceId"].(string)
	version, _ := value["contentVersion"].(string)
	video, ok := value["video"].(map[string]any)
	if !ok || !mediaIdentifier.MatchString(id) || !mediaHex64.MatchString(version) {
		return false, false
	}
	expiry, _ := video["expiresAt"].(string)
	expires, err := time.Parse(time.RFC3339Nano, expiry)
	if err != nil {
		return true, true
	}
	var token string
	for _, pair := range [][2]string{{"hlsUrl", "video.m3u8"}, {"dashUrl", "video.mpd"}} {
		raw, _ := video[pair[0]].(string)
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Port() != "" || (u.Hostname() != "videodelivery.net" && !strings.HasSuffix(u.Hostname(), ".cloudflarestream.com")) {
			return true, true
		}
		parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
		if len(parts) != 3 || parts[1] != "manifest" || parts[2] != pair[1] || (token != "" && token != parts[0]) {
			return true, true
		}
		token = parts[0]
	}
	pieces := strings.Split(token, ".")
	if len(pieces) != 3 {
		return true, true
	}
	headerBytes, e1 := base64.RawURLEncoding.DecodeString(pieces[0])
	claimsBytes, e2 := base64.RawURLEncoding.DecodeString(pieces[1])
	var header struct {
		Alg string `json:"alg"`
		Typ string `json:"typ"`
		Kid string `json:"kid"`
	}
	var claims struct {
		Sub string `json:"sub"`
		Kid string `json:"kid"`
		Iat int64  `json:"iat"`
		Nbf int64  `json:"nbf"`
		Exp int64  `json:"exp"`
	}
	decode := func(raw []byte, target any) error {
		d := json.NewDecoder(bytes.NewReader(raw))
		d.DisallowUnknownFields()
		return d.Decode(target)
	}
	if e1 != nil || e2 != nil || decode(headerBytes, &header) != nil || decode(claimsBytes, &claims) != nil || header.Alg != "RS256" || header.Typ != "JWT" || header.Kid != claims.Kid || claims.Kid == "" || !mediaHex32.MatchString(claims.Sub) || claims.Exp-claims.Iat > 300 || claims.Exp <= claims.Iat || claims.Iat > time.Now().Unix()+30 || claims.Exp > time.Now().Unix()+330 || claims.Nbf != claims.Iat-30 || claims.Exp != expires.Unix() {
		return true, true
	}
	clone := make(map[string]any, len(value))
	for key, child := range value {
		clone[key] = child
	}
	videoClone := make(map[string]any, len(video))
	for key, child := range video {
		videoClone[key] = child
	}
	videoClone["hlsUrl"] = ""
	videoClone["dashUrl"] = ""
	clone["video"] = videoClone
	return true, scanRealmBrokerJSONValueWithoutMedia(clone)
}

func scanRealmBrokerJSONValueWithoutMedia(value any) bool {
	switch typed := value.(type) {
	case map[string]any:
		for key, child := range typed {
			if _, forbidden := realmBrokerCredentialKeys[normalizeRealmBrokerCredentialKey(key)]; forbidden {
				return true
			}
			if scanRealmBrokerJSONValueWithoutMedia(child) {
				return true
			}
		}
	case []any:
		for _, child := range typed {
			if scanRealmBrokerJSONValueWithoutMedia(child) {
				return true
			}
		}
	case string:
		return realmBrokerCredentialValue(typed)
	}
	return false
}
