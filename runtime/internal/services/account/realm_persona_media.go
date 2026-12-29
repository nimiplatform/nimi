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
	"strconv"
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
	PublicationGeneration *int32
	Delivery              json.RawMessage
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

func (r personaResource) owned(accountID, id, kind string) bool {
	return r.ID == id && r.ControllerKind == "ACCOUNT" && r.ControllerID == accountID && (r.DeliveryAccess == "SIGNED" || r.DeliveryAccess == "PUBLIC") && r.ResourceType == kind
}

func invalidPersonaResponse() error {
	return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONTRACT_INVALID)
}

func personaMediaConflict() error {
	return grpcerr.WithReasonCode(codes.Aborted, runtimev1.ReasonCode_REALM_CONFLICT)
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
	expectedStatus := http.StatusOK
	switch operation {
	case "createImageDirectUpload", "createAudioDirectUpload":
		expectedStatus = http.StatusCreated
	case "finalizeResource":
		expectedStatus = http.StatusAccepted
	}
	switch result.status {
	case expectedStatus:
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return status.Error(codes.InvalidArgument, "Review the selected Persona media and role.")
	case http.StatusConflict:
		// Expose the classification only, never the Realm response or owner.
		var conflict struct{ ReasonCode string }
		if jsonstrict.RejectDuplicateKeys(result.body) != nil || json.Unmarshal(result.body, &conflict) != nil {
			return invalidPersonaResponse()
		}
		if conflict.ReasonCode == "AUTH_ACCOUNT_CONTEXT_CHANGED" {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
		}
		return personaMediaConflict()
	case http.StatusTooManyRequests:
		return status.Error(codes.ResourceExhausted, "Media limit reached.")
	case http.StatusUnauthorized, http.StatusForbidden:
		return status.Error(codes.PermissionDenied, "Check the current account.")
	case http.StatusNotFound:
		return status.Error(codes.NotFound, "The selected Persona or media is unavailable.")
	default:
		return invalidPersonaResponse()
	}
	if scanRealmBrokerResponseHeadersForCredentials(result.header) != nil {
		return invalidPersonaResponse()
	}
	if op.mediaUpload {
		if jsonstrict.Decode(result.body, dest) != nil {
			return invalidPersonaResponse()
		}
	} else if jsonstrict.RejectDuplicateKeys(result.body) != nil || json.Unmarshal(result.body, dest) != nil {
		return invalidPersonaResponse()
	}
	if s.RevalidateRealmSourceMaterializationAccount(ctx, cred.lease) != nil {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	return nil
}

func (s *Service) putPersonaMedia(ctx context.Context, upload realmMediaUploadSession, data []byte) error {
	unavailable := grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_REALM_UNAVAILABLE)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, upload.UploadURL, bytes.NewReader(data))
	if err != nil {
		return unavailable
	}
	req.Header.Set("Content-Type", upload.Transport.ContentType)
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

// An unclaimed upload belongs to the registered App and the reviewed edition.
// Do not send the App subject, local path or session identity to Realm.
func personaAssetBinding(app string, work personaWork, role, digest string) string {
	id := sha256.Sum256([]byte(strings.Join([]string{
		"nimi.persona-media/v2", app, work.ID, role, work.ContentHash,
		strconv.FormatUint(uint64(*work.ContentRevision), 10), digest,
	}, "\x00")))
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
		return cred, w, personaMediaConflict()
	}
	return cred, w, current()
}

func (w personaWork) declares(role, resourceID string) bool {
	for _, r := range w.Profile.Assets.ResourceRefs {
		// For reference images, purpose can name a slot within that role.
		if r.RefID == resourceID && (r.Kind == role && (role == "referenceImage" || r.Purpose == "" || r.Purpose == role) || r.Purpose == role && strings.EqualFold(r.Kind, mediaKind(role))) {
			return true
		}
	}
	return false
}

func (r personaResource) receipt(role string) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	invalid := invalidPersonaResponse()
	ds := r.DeliveryStatus
	canceled := ds.Upload != nil && ds.Upload.State == "CANCELED"
	if !oneOfText(ds.State, "PROCESSING", "PUBLISHING", "READY", "REVOKING", "REVOKED", "FAILED", "UNAVAILABLE") ||
		!(oneOfText(r.Status, "READY", "PENDING", "FAILED") || r.Status == "DELETED" && canceled) || !mediaIdentifier.MatchString(r.ID) {
		return nil, invalid
	}
	response := &runtimev1.LocalAppPersonaMediaReceipt{ResourceId: r.ID, Role: role, DeliveryAccess: r.DeliveryAccess, DeliveryState: ds.State, RevocationNotBefore: ds.RevocationNotBefore}
	if ds.FailureCode != "" {
		if !mediaIdentifier.MatchString(ds.FailureCode) {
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
		if u.State != "COMMITTED" && !canceled && r.DeliveryAccess != "SIGNED" {
			return nil, invalid
		}
		if !mediaIdentifier.MatchString(u.RequestID) || !validUploadState(r.Status, ds.State, u.State) {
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
	// Size is a fact about the Realm object, not a payload allowance.
	limit := int64(32 << 20)
	if role == "voiceSample" {
		limit = 128 << 20
	}
	if !localAppPersonaHashPattern.MatchString(hash) || size <= 0 || size > limit || !mediaUploadMIME(mediaKind(role), mime) {
		return nil, invalid
	}
	response.Sha256 = "sha256:" + hash
	response.MediaType = mime
	response.SizeBytes = uint32(size)
	delivery, err := realmmedia.Decode(r.Delivery)
	if err != nil {
		return nil, invalid
	}
	if ds.State != "READY" {
		if r.PublicationGeneration != nil || delivery != nil {
			return nil, invalid
		}
		return response, nil
	}
	if r.Status != "READY" || ds.Upload != nil && ds.Upload.State != "COMMITTED" ||
		r.PublicationGeneration == nil || *r.PublicationGeneration < 1 {
		return nil, invalid
	}
	// Persona receipts confirm the intended rendition without disclosing URLs.
	// A delivery included in an upload receipt must identify that very edition.
	response.Ready = true
	if delivery != nil {
		if delivery.ResourceId != r.ID || delivery.ContentVersion != hash || delivery.PublicationGeneration != *r.PublicationGeneration {
			return nil, invalid
		}
		switch role {
		case "voiceSample":
			response.Ready = delivery.PreviewUrl != "" && delivery.PreviewUrl != delivery.OriginalUrl
		case "avatar":
			response.Ready = realmmedia.Image(delivery, "avatar", 160) != nil
		default:
			response.Ready = realmmedia.Image(delivery, "detail", 960) != nil
		}
	}
	if response.Ready {
		response.PublicationGeneration = r.PublicationGeneration
	}
	return response, nil
}

func personaUploadID(binding, requestID string) string {
	key := sha256.Sum256([]byte(binding + "\x00" + requestID))
	return "persona-" + hex.EncodeToString(key[:])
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
	ref := personaAssetBinding(d.RegisteredAppSubject, work, req.Role, hash)
	requestID := personaUploadID(ref, req.RequestId)
	id := req.ResourceId
	invalid := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONFLICT)
	prepare := func() (realmMediaUploadSession, error) {
		var upload realmMediaUploadSession
		if err := current(); err != nil {
			return upload, err
		}
		body, _ := json.Marshal(map[string]any{"destination": map[string]string{"kind": "persona", "objectId": req.PersonaCharacterId, "purpose": req.Role}, "requestId": requestID, "mimeType": req.MediaType, "sizeBytes": req.SizeBytes, "hashSha256": hash, "deliveryAccess": "SIGNED", "controllerKind": "ACCOUNT", "sourceRef": ref, "label": "Persona " + req.Role})
		if err := s.personaResourceRequest(ctx, cred, operation, realmUnaryRequestJSON{Body: body}, &upload); err != nil {
			return upload, err
		}
		if !upload.validFor(requestID, kind, req.MediaType, "SIGNED") {
			return upload, invalidPersonaResponse()
		}
		return upload, nil
	}
	var detail personaResource
	lookup := func() error {
		if err := current(); err != nil {
			return err
		}
		return s.personaResourceRequest(ctx, cred, "getResourceUpload", realmUnaryRequestJSON{Path: map[string]any{"requestId": requestID}}, &detail)
	}
	// A lost preparation reply can be recovered after restart by the exact
	// request key. Only a confirmed miss on prepare can start a new intent.
	err = lookup()
	if req.Action == "prepare" && status.Code(err) == codes.NotFound {
		upload, prepareErr := prepare()
		if prepareErr != nil {
			return nil, prepareErr
		}
		id = upload.ResourceID
		err = lookup()
	} else if req.Action == "prepare" {
		id = detail.ID
	}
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
	// Recovery never triggers another PUT or finalize. Realm owns the
	// unclaimed-intent check when abandoning even a committed upload.
	if req.Action == "prepare" || req.Action == "status" || result.UploadState == "CANCELED" {
		return result, nil
	}
	if req.Action != "cancel" {
		if result.UploadState != "PREPARED" {
			return result, nil
		}
		if detail.Status != "PENDING" || detail.DeliveryAccess != "SIGNED" {
			return nil, invalid
		}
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
		if err := s.putPersonaMedia(ctx, upload, content); err != nil {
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
		if !matches(updated) || req.Action == "cancel" && updated.DeliveryStatus.Upload.State != "CANCELED" ||
			req.Action == "finalize" && updated.DeliveryStatus.Upload.State == "PREPARED" {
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
