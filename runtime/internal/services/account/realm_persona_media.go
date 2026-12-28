package account

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	"github.com/nimiplatform/nimi/runtime/internal/realmmedia"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type personaUploadProgress struct {
	RequestID, State, ExpiresAt, ExpectedHash, ExpectedMime string
	ExpectedSize                                            int64
}
type personaResource struct {
	ID, ResourceType, Status, ControllerKind, ControllerID, DeliveryAccess string
	WorldID, SourceRef, HashSHA256, MimeType                               string
	SizeBytes                                                              int64
	DeliveryStatus                                                         struct {
		State, FailureCode, RevocationNotBefore string
		Upload                                  *personaUploadProgress
	}
	Delivery json.RawMessage
}
type personaWork struct {
	ID, OwnerAccountID, ContentHash, Visibility, WorldID string
	ContentRevision                                      *uint32
	Profile                                              struct {
		Assets struct {
			ResourceRefs []struct{ RefID, Kind, Purpose string }
		}
	}
}

type personaUpload struct {
	ResourceID, RequestID, ResourceType, UploadURL, Status, DeliveryAccess string
	Transport                                                              struct{ Method, BodyKind, ContentType string }
}

var personaResourceID = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")

func (r personaResource) owned(accountID, id, kind string) bool {
	return r.ID == id && r.ControllerKind == "ACCOUNT" && r.ControllerID == accountID && (r.DeliveryAccess == "SIGNED" || r.DeliveryAccess == "PUBLIC") && r.ResourceType == kind
}

func (r personaResource) media() (*runtimev1.RealmMediaDelivery, error) {
	if r.Status != "READY" || r.DeliveryStatus.State != "READY" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONFLICT)
	}
	delivery, err := realmmedia.Decode(r.Delivery)
	if err != nil || delivery == nil || delivery.ResourceId != r.ID || delivery.ContentVersion != r.HashSHA256 {
		return nil, invalidPersonaResponse()
	}
	return delivery, nil
}

func invalidPersonaResponse() error {
	return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONTRACT_INVALID)
}

// These are private, fixed Account operations. No caller-supplied Realm
// method, network destination, request envelope or credential is forwarded.
func (s *Service) personaResourceRequest(ctx context.Context, cred realmSourceMaterializationCredentialLease, operation string,
	request realmUnaryRequestJSON, dest any) error {
	unavailable := grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_REALM_UNAVAILABLE)
	op, ok := realmBrokerOperations[operation]
	if !ok || validateRealmUnaryRequestShape(op, request) != nil {
		return invalidPersonaResponse()
	}
	target, err := buildRealmUnaryURL(cred.baseURL, op, request)
	if err != nil {
		return invalidPersonaResponse()
	}
	client := &http.Client{Timeout: realmUnaryDefaultTimeout}
	if s.realmHTTP != nil {
		*client = *s.realmHTTP
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if s.RevalidateRealmSourceMaterializationAccount(ctx, cred.lease) != nil {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	result := s.doRealmUnaryHTTP(ctx, client, target, op, request, cred.bearer)
	if err := ctx.Err(); err != nil {
		return status.FromContextError(err).Err()
	}
	if result.err != nil || result.failure.GetReasonCode() == runtimev1.ReasonCode_REALM_UNAVAILABLE || result.status >= 500 || result.status == http.StatusRequestTimeout {
		return unavailable
	}
	if result.failure != nil {
		return invalidPersonaResponse()
	}
	switch result.status {
	case http.StatusOK, http.StatusCreated, http.StatusAccepted:
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return status.Error(codes.InvalidArgument, "Review the selected Persona media and role.")
	case http.StatusConflict:
		if operation == "updateResource" {
			// This operation has two disjoint 409s. Only the classification is
			// public. Never pass through a Realm body, message or account id.
			var conflict struct {
				ReasonCode string `json:"reasonCode"`
				Code       string `json:"code"`
			}
			if jsonstrict.RejectDuplicateKeys(result.body) != nil || json.Unmarshal(result.body, &conflict) != nil {
				return invalidPersonaResponse()
			}
			if conflict.ReasonCode == "AUTH_ACCOUNT_CONTEXT_CHANGED" {
				return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
			}
			if conflict.Code == "RESOURCE_ACCESS_VERSION_CONFLICT" {
				return mediaAccessConflict()
			}
		}
		return mediaAccessConflict()
	case http.StatusTooManyRequests:
		return status.Error(codes.ResourceExhausted, "Media limit reached.")
	case http.StatusUnauthorized, http.StatusForbidden:
		return status.Error(codes.PermissionDenied, "Check the current account.")
	case http.StatusNotFound:
		return status.Error(codes.NotFound, "The selected Persona or media is unavailable.")
	default:
		return invalidPersonaResponse()
	}
	if scanRealmBrokerResponseHeadersForCredentials(result.header) != nil || jsonstrict.RejectDuplicateKeys(result.body) != nil ||
		json.Unmarshal(result.body, dest) != nil {
		return invalidPersonaResponse()
	}
	if s.RevalidateRealmSourceMaterializationAccount(ctx, cred.lease) != nil {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	return nil
}

func (s *Service) putPersonaMedia(ctx context.Context, upload personaUpload, mediaType string, data []byte) error {
	target, err := url.Parse(upload.UploadURL)
	unavailable := grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_REALM_UNAVAILABLE)
	if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil || target.Fragment != "" ||
		target.RawQuery == "" || upload.Transport.Method != "PUT" || upload.Transport.BodyKind != "BINARY" || upload.Transport.ContentType != mediaType {
		return unavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target.String(), bytes.NewReader(data))
	if err != nil {
		return unavailable
	}
	req.Header.Set("Content-Type", mediaType)
	// The signed upload receives bytes only. Never send Realm cookies or bearer.
	client := &http.Client{Timeout: realmUnaryDefaultTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if s.realmHTTP != nil {
		client.Transport = s.realmHTTP.Transport
	}
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return status.FromContextError(ctx.Err()).Err()
		}
		return unavailable
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return unavailable
	}
	return nil
}

// Bind the receipt to one Persona, one media role and the approved bytes.
// A file prepared for another work cannot satisfy this request.
func personaAssetBinding(personaID, role, digest string) string {
	id := sha256.Sum256([]byte("nimi.persona-media/v1\x00" + personaID + "\x00" + role + "\x00" + digest))
	return "persona-media:" + hex.EncodeToString(id[:])
}

func mediaKind(role string) string {
	if role == "voiceSample" {
		return "AUDIO"
	}
	return "IMAGE"
}

func (s *Service) personaCredential(ctx context.Context, d LocalAppCallerDecision) (realmSourceMaterializationCredentialLease, error) {
	cred, err := s.captureRealmSourceMaterializationCredential(ctx, d.AccountID)
	switch {
	case ctx.Err() != nil:
		return realmSourceMaterializationCredentialLease{}, status.FromContextError(ctx.Err()).Err()
	case err != nil && !errors.Is(err, ErrRealmSourceMaterializationAccountLease):
		return realmSourceMaterializationCredentialLease{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_REALM_UNAVAILABLE)
	case err != nil || cred.lease.Generation != d.AccountGeneration:
		return realmSourceMaterializationCredentialLease{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	return cred, nil
}

func (s *Service) capturePersonaWork(ctx context.Context, d LocalAppCallerDecision, id, hash string, revision uint32, current func() error) (realmSourceMaterializationCredentialLease, personaWork, error) {
	var w personaWork
	if err := current(); err != nil {
		return realmSourceMaterializationCredentialLease{}, w, err
	}
	cred, err := s.personaCredential(ctx, d)
	if err != nil {
		return cred, w, err
	}
	if err := s.personaResourceRequest(ctx, cred, "WorldCoreController_getPersonaCharacter", realmUnaryRequestJSON{Path: map[string]any{"personaCharacterId": id}}, &w); err != nil {
		return cred, w, err
	}
	if w.ID != id || w.OwnerAccountID != d.AccountID || !oneOfText(w.Visibility, "private", "unlisted", "public") || w.WorldID == "" {
		return cred, w, status.Error(codes.PermissionDenied, "Select your own Persona.")
	}
	if w.ContentHash != hash || w.ContentRevision == nil || *w.ContentRevision != revision {
		return cred, w, mediaAccessConflict()
	}
	return cred, w, current()
}

func (w personaWork) declares(role, resourceID string) bool {
	for _, r := range w.Profile.Assets.ResourceRefs {
		if r.RefID == resourceID && (r.Kind == role && (r.Purpose == "" || r.Purpose == role) || r.Purpose == role && strings.EqualFold(r.Kind, mediaKind(role))) {
			return true
		}
	}
	return false
}

func (r personaResource) receipt(role string) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	invalid := invalidPersonaResponse()
	ds := r.DeliveryStatus
	if !oneOfText(ds.State, "PROCESSING", "PUBLISHING", "READY", "REVOKING", "REVOKED", "FAILED", "UNAVAILABLE") ||
		!oneOfText(r.Status, "READY", "PENDING", "FAILED") || !personaResourceID.MatchString(r.ID) {
		return nil, invalid
	}
	response := &runtimev1.LocalAppPersonaMediaReceipt{ResourceId: r.ID, Role: role, DeliveryAccess: r.DeliveryAccess, DeliveryState: ds.State, RevocationNotBefore: ds.RevocationNotBefore}
	if ds.FailureCode != "" {
		if !personaResourceID.MatchString(ds.FailureCode) {
			return nil, invalid
		}
		response.FailureCode = ds.FailureCode
	}
	if ds.RevocationNotBefore != "" {
		if _, err := time.Parse(time.RFC3339Nano, ds.RevocationNotBefore); err != nil {
			return nil, invalid
		}
	}
	hash, mime, size := r.HashSHA256, r.MimeType, r.SizeBytes
	if u := ds.Upload; u != nil {
		if u.State != "COMMITTED" && r.DeliveryAccess != "SIGNED" {
			return nil, invalid
		}
		if !oneOfText(u.State, "PREPARED", "QUEUED", "FREEZING", "PROCESSING", "COMMITTED", "FAILED", "CANCELED") {
			return nil, invalid
		}
		if _, err := time.Parse(time.RFC3339Nano, u.ExpiresAt); err != nil {
			return nil, invalid
		}
		response.UploadState = u.State
		response.ExpiresAt = u.ExpiresAt
		if u.State == "COMMITTED" {
			if hash != u.ExpectedHash || size != u.ExpectedSize || mime != u.ExpectedMime {
				return nil, invalid
			}
		} else {
			hash, mime, size = u.ExpectedHash, u.ExpectedMime, u.ExpectedSize
		}
	}
	if !localAppPersonaHashPattern.MatchString(hash) || size <= 0 || size > 32<<20 || len(mime) > 128 || !strings.HasPrefix(mime, strings.ToLower(mediaKind(role))+"/") {
		return nil, invalid
	}
	response.Sha256 = "sha256:" + hash
	response.MediaType = mime
	response.SizeBytes = uint32(size)
	if ds.State == "READY" {
		if ds.Upload != nil && ds.Upload.State != "COMMITTED" {
			return nil, invalid
		}
		delivery, err := r.media()
		if err != nil {
			return nil, err
		}
		// A voice preview is the only audio rendition a publication can use.
		// Do not project either URL to an authoring client.
		switch role {
		case "voiceSample":
			response.Ready = delivery.PreviewUrl != "" && delivery.PreviewUrl != delivery.OriginalUrl
		case "avatar":
			response.Ready = realmmedia.Image(delivery, "avatar", 160) != nil
		default:
			response.Ready = realmmedia.Image(delivery, "detail", 960) != nil
		}
		if response.Ready {
			// realmmedia.Decode already checked a positive int32 generation.
			// Never infer it from a content hash or a Persona revision.
			response.PublicationGeneration = &delivery.PublicationGeneration
		}
	}
	return response, nil
}

func (s *Service) getPersonaResource(ctx context.Context, cred realmSourceMaterializationCredentialLease, id string) (personaResource, error) {
	var r personaResource
	err := s.personaResourceRequest(ctx, cred, "getResource", realmUnaryRequestJSON{Path: map[string]any{"resourceId": id}}, &r)
	return r, err
}

func personaUploadID(d LocalAppCallerDecision, r *runtimev1.StoreLocalAppPersonaMediaRequest) string {
	key := sha256.Sum256([]byte(d.RegisteredAppSubject + "\x00" + r.PersonaCharacterId + "\x00" + r.Role + "\x00" + r.RequestId + "\x00" + r.Sha256))
	return "persona-" + hex.EncodeToString(key[:])
}

// Only an exact matching intent can recover a lost preparation response.
// The list operation is internal. Never return a user's file library to an App.
func (s *Service) findPersonaUpload(ctx context.Context, cred realmSourceMaterializationCredentialLease, ref, requestID string, current func() error) (string, error) {
	query := map[string]any{"sourceRef": ref, "controllerKind": "ACCOUNT", "take": float64(50)}
	for i := 0; i < 8; i++ {
		if err := current(); err != nil {
			return "", err
		}
		var page struct {
			Items      []personaResource
			NextCursor string
		}
		if err := s.personaResourceRequest(ctx, cred, "listResources", realmUnaryRequestJSON{Query: query}, &page); err != nil {
			return "", err
		}
		if page.Items == nil || len(page.Items) > 50 || len(page.NextCursor) > 2048 {
			return "", invalidPersonaResponse()
		}
		for _, entry := range page.Items {
			if entry.SourceRef == ref && entry.DeliveryStatus.Upload != nil && entry.DeliveryStatus.Upload.RequestID == requestID && personaResourceID.MatchString(entry.ID) {
				return entry.ID, nil
			}
		}
		if page.NextCursor == "" {
			return "", nil
		}
		query["cursor"] = page.NextCursor
	}
	return "", status.Error(codes.ResourceExhausted, "Too many upload intents for this file.")
}

// @nimi-authority: rule.nimi.runtime.protected-session.persona-media
func (s *Service) StoreOwnedPersonaMedia(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.StoreLocalAppPersonaMediaRequest, content []byte, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	cred, work, err := s.capturePersonaWork(ctx, d, req.PersonaCharacterId, req.BaseContentHash, req.BaseContentRevision, current)
	if err != nil {
		return nil, err
	}
	kind, operation := "IMAGE", "createImageDirectUpload"
	if req.Role == "voiceSample" {
		kind, operation = "AUDIO", "createAudioDirectUpload"
	}
	hash := strings.TrimPrefix(req.Sha256, "sha256:")
	requestID := personaUploadID(d, req)
	ref := personaAssetBinding(req.PersonaCharacterId, req.Role, hash)
	id := req.ResourceId
	invalid := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONFLICT)
	prepare := func() (personaUpload, error) {
		var upload personaUpload
		if err := current(); err != nil {
			return upload, err
		}
		body, _ := json.Marshal(map[string]any{"requestId": requestID, "mimeType": req.MediaType, "sizeBytes": req.SizeBytes, "hashSha256": hash, "deliveryAccess": "SIGNED", "controllerKind": "ACCOUNT", "sourceRef": ref, "label": "Persona " + req.Role})
		if err := s.personaResourceRequest(ctx, cred, operation, realmUnaryRequestJSON{Body: body}, &upload); err != nil {
			return upload, err
		}
		if upload.RequestID != requestID || !personaResourceID.MatchString(upload.ResourceID) || upload.Status != "PENDING" || upload.DeliveryAccess != "SIGNED" || upload.ResourceType != kind {
			return upload, invalid
		}
		return upload, nil
	}
	if req.Action == "prepare" {
		id, err = s.findPersonaUpload(ctx, cred, ref, requestID, current)
		if err != nil {
			return nil, err
		}
		if id == "" {
			upload, err := prepare()
			if err != nil {
				return nil, err
			}
			id = upload.ResourceID
		}
	}
	if err := current(); err != nil {
		return nil, err
	}
	detail, err := s.getPersonaResource(ctx, cred, id)
	if err != nil {
		return nil, err
	}
	matches := func(r personaResource) bool {
		u := r.DeliveryStatus.Upload
		return r.owned(d.AccountID, id, kind) && r.SourceRef == ref && (r.WorldID == "" || r.WorldID == work.WorldID) && u != nil &&
			u.RequestID == requestID && u.ExpectedHash == hash && u.ExpectedSize == int64(req.SizeBytes) && u.ExpectedMime == req.MediaType
	}
	if !matches(detail) {
		return nil, invalid
	}
	result, err := detail.receipt(req.Role)
	if err != nil {
		return nil, err
	}
	if err := current(); err != nil {
		return nil, err
	}
	// Observing a queued, processing, terminal or released upload has no
	// effect. In particular, reconnection never triggers a second PUT.
	if req.Action == "prepare" || req.Action == "status" || result.UploadState != "PREPARED" {
		return result, nil
	}
	if detail.Status != "PENDING" || detail.DeliveryAccess != "SIGNED" {
		return nil, invalid
	}
	if req.Action != "cancel" {
		deadline, _ := time.Parse(time.RFC3339Nano, result.ExpiresAt)
		if !time.Now().Before(deadline) {
			return nil, invalid
		}
	}
	switch req.Action {
	case "upload":
		upload, err := prepare()
		if err != nil {
			return nil, err
		}
		if upload.ResourceID != id || len(content) != int(req.SizeBytes) {
			return nil, invalid
		}
		if err := current(); err != nil {
			return nil, err
		}
		if err := s.putPersonaMedia(ctx, upload, req.MediaType, content); err != nil {
			return nil, err
		}
		result.PutConfirmed = true
	case "finalize", "cancel":
		method := "finalizeResource"
		if req.Action == "cancel" {
			method = "cancelResourceUpload"
		}
		body, _ := json.Marshal(map[string]string{"requestId": requestID})
		var updated personaResource
		if err := s.personaResourceRequest(ctx, cred, method, realmUnaryRequestJSON{Path: map[string]any{"resourceId": id}, Body: body}, &updated); err != nil {
			return nil, err
		}
		if !matches(updated) {
			return nil, invalid
		}
		result, err = updated.receipt(req.Role)
		if err != nil {
			return nil, err
		}
	default:
		return nil, invalid
	}
	if err := current(); err != nil {
		return nil, err
	}
	return result, nil
}
