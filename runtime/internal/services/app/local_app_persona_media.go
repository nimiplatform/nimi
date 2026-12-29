package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"math"
	"regexp"
	"strings"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type personaMediaOwner interface {
	StoreOwnedPersonaMedia(context.Context, accountservice.LocalAppCallerDecision, *runtimev1.StoreLocalAppPersonaMediaRequest, []byte, func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error)
}

var personaMediaHash = regexp.MustCompile("^[0-9a-f]{64}$")
var personaMediaRequest = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")

func validPersonaMediaInput(req *runtimev1.StoreLocalAppPersonaMediaRequest) bool {
	if req == nil || len(req.ProtoReflect().GetUnknown()) > 0 || !validWork(req.PersonaCharacterId, req.BaseContentHash) ||
		!personaMediaRequest.MatchString(req.RequestId) || req.SizeBytes == 0 || req.SizeBytes > 32<<20 ||
		!strings.HasPrefix(req.Sha256, "sha256:") || !personaMediaHash.MatchString(strings.TrimPrefix(req.Sha256, "sha256:")) ||
		(req.ResourceId != "" && !personaMediaRequest.MatchString(req.ResourceId)) {
		return false
	}
	switch req.Action {
	case "prepare":
		if req.ResourceId != "" {
			return false
		}
	case "upload", "finalize", "status", "cancel":
		if req.ResourceId == "" {
			return false
		}
	default:
		return false
	}
	normalized, err := appstorage.NormalizeAssetRelativePath(req.RelativePath)
	if err != nil || normalized != req.RelativePath {
		return false
	}
	switch req.Role {
	case "avatar", "portrait", "profileCover", "referenceImage":
		switch req.MediaType {
		case "image/png", "image/jpeg", "image/webp", "image/gif":
			return true
		}
	case "voiceSample":
		switch req.MediaType {
		case "audio/wav", "audio/mpeg", "audio/flac", "audio/ogg", "audio/mp4", "audio/webm":
			return true
		}
	}
	return false
}

// @nimi-authority: rule.nimi.runtime.protected-session.persona-media
// The caller can select a file only inside its own current save partition.
// Neither a local path nor the Realm upload capability crosses the other boundary.
func (s *Service) StoreLocalAppPersonaMedia(ctx context.Context, req *runtimev1.StoreLocalAppPersonaMediaRequest) (*runtimev1.StoreLocalAppPersonaMediaResponse, error) {
	d, current, err := s.personaAdmission(ctx, localappop.IngressPersonaMediaStore, localappop.OperationPersonaMediaStore, localappop.AppOperationIDPersonaMediaStore)
	if err != nil {
		return nil, err
	}
	if !validPersonaMediaInput(req) {
		return nil, status.Error(codes.InvalidArgument, "Invalid Persona media selection.")
	}
	owner, ok := s.accountProjection.(personaMediaOwner)
	if !ok {
		return nil, personaUnavailable()
	}
	var content []byte
	if req.Action == "prepare" || req.Action == "upload" {
		store, err := s.localAppAssets()
		if err != nil {
			return nil, localAppAssetFailure(err)
		}
		subject, err := s.resolveSaveOwner(ctx, localAppAssetOwner(d))
		if err != nil {
			return nil, localAppAssetFailure(err)
		}
		input, err := store.Open(ctx, subject, req.RelativePath)
		if err != nil {
			return nil, localAppAssetFailure(err)
		}
		defer func() { _ = input.Body.Close() }()
		if input.Record.SizeBytes != int64(req.SizeBytes) || input.Record.MediaType != req.MediaType || input.Record.SHA256 != req.Sha256 {
			return nil, localAppAssetFailure(appstorage.ErrAssetContentConflict)
		}
		content, err = io.ReadAll(io.LimitReader(input.Body, int64(req.SizeBytes)+1))
		if err != nil {
			return nil, localAppAssetFailure(err)
		}
		digest := sha256.Sum256(content)
		if len(content) != int(req.SizeBytes) || req.Sha256 != "sha256:"+hex.EncodeToString(digest[:]) {
			return nil, localAppAssetFailure(appstorage.ErrAssetContentConflict)
		}
	}
	receipt, err := owner.StoreOwnedPersonaMedia(ctx, d, req, content, current)
	if err != nil {
		return nil, err
	}
	if receipt == nil {
		return nil, personaUnavailable()
	}
	return &runtimev1.StoreLocalAppPersonaMediaResponse{Receipt: receipt}, nil
}

func localPersonaID(id string) bool {
	return id != "" && len(id) <= 512 && strings.TrimSpace(id) == id && !strings.ContainsFunc(id, unicode.IsControl)
}
func validWork(id, hash string) bool { return localPersonaID(id) && personaMediaHash.MatchString(hash) }

func personaUnavailable() error {
	return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
}

func (s *Service) personaAdmission(ctx context.Context, ingress localappop.Ingress, operation localappop.Operation, capability string) (accountservice.LocalAppCallerDecision, func() error, error) {
	denied := status.Error(codes.PermissionDenied, "Persona operation unavailable.")
	d, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || d.Operation != operation || d.OperationCapability != capability || d.AuthorityClass != localappop.AuthorityClassAppAccess || !d.HasActivatedDomain("realm.data") ||
		d.RegisteredAppSubject == "" || d.AccountID == "" || d.AccountGeneration == 0 || !s.now().Before(d.ExpiresAt) {
		return d, nil, denied
	}
	return d, func() error {
		if err := ctx.Err(); err != nil {
			return status.FromContextError(err).Err()
		}
		check, err := s.AuthorizeLocalAppIngress(ctx, ingress)
		if err != nil {
			return err
		}
		next, ok := accountservice.AuthorizedLocalAppDecisionFromContext(check)
		if !ok || next.SessionID != d.SessionID || next.RealmEnvironmentID != d.RealmEnvironmentID || next.AccountGeneration != d.AccountGeneration || next.AccountID != d.AccountID ||
			next.RegisteredAppSubject != d.RegisteredAppSubject || next.Operation != operation || next.OperationCapability != capability || next.DeclarationGeneration != d.DeclarationGeneration ||
			next.SourceGeneration != d.SourceGeneration || !next.HasActivatedDomain("realm.data") {
			return denied
		}
		return nil
	}, nil
}

type personaPublicationOwner interface {
	InspectOwnedPersonaMedia(context.Context, accountservice.LocalAppCallerDecision, *runtimev1.InspectLocalAppPersonaMediaRequest, func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error)
	ChangeOwnedPersonaMediaAccess(context.Context, accountservice.LocalAppCallerDecision, *runtimev1.SetLocalAppPersonaMediaAccessRequest, func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error)
	ReadOwnedPersonaReadiness(context.Context, accountservice.LocalAppCallerDecision, string, func() error) (*runtimev1.GetLocalAppPersonaReadinessResponse, error)
}

func validMediaTarget(id, hash, ref, role string, revision uint32) bool {
	if !validWork(id, hash) || !personaMediaRequest.MatchString(ref) || revision > math.MaxInt32 {
		return false
	}
	switch role {
	case "avatar", "portrait", "profileCover", "referenceImage", "voiceSample":
		return true
	}
	return false
}

func (s *Service) InspectLocalAppPersonaMedia(ctx context.Context, r *runtimev1.InspectLocalAppPersonaMediaRequest) (*runtimev1.InspectLocalAppPersonaMediaResponse, error) {
	d, current, err := s.personaAdmission(ctx, localappop.IngressPersonaMediaInspect, localappop.OperationPersonaMediaInspect, localappop.AppOperationIDPersonaMediaInspect)
	if err != nil {
		return nil, err
	}
	if r == nil || len(r.ProtoReflect().GetUnknown()) != 0 || !validMediaTarget(r.PersonaCharacterId, r.BaseContentHash, r.ResourceId, r.Role, r.BaseContentRevision) {
		return nil, status.Error(codes.InvalidArgument, "Invalid Persona resource.")
	}
	owner, ok := s.accountProjection.(personaPublicationOwner)
	if !ok {
		return nil, personaUnavailable()
	}
	receipt, err := owner.InspectOwnedPersonaMedia(ctx, d, r, current)
	if err != nil {
		return nil, err
	}
	if receipt == nil {
		return nil, personaUnavailable()
	}
	return &runtimev1.InspectLocalAppPersonaMediaResponse{Receipt: receipt}, nil
}

func (s *Service) SetLocalAppPersonaMediaAccess(ctx context.Context, r *runtimev1.SetLocalAppPersonaMediaAccessRequest) (*runtimev1.SetLocalAppPersonaMediaAccessResponse, error) {
	d, current, err := s.personaAdmission(ctx, localappop.IngressPersonaMediaAccess, localappop.OperationPersonaMediaAccess, localappop.AppOperationIDPersonaMediaAccess)
	if err != nil {
		return nil, err
	}
	if r == nil || len(r.ProtoReflect().GetUnknown()) != 0 || !r.Confirmed || !validMediaTarget(r.PersonaCharacterId, r.BaseContentHash, r.ResourceId, r.Role, r.BaseContentRevision) ||
		!strings.HasPrefix(r.Sha256, "sha256:") || !personaMediaHash.MatchString(strings.TrimPrefix(r.Sha256, "sha256:")) ||
		r.ExpectedPublicationGeneration < 1 || (r.ExpectedAccess != "SIGNED" && r.ExpectedAccess != "PUBLIC") ||
		(r.DeliveryAccess != "SIGNED" && r.DeliveryAccess != "PUBLIC") {
		return nil, status.Error(codes.InvalidArgument, "Confirm one precise change to Persona resource access.")
	}
	owner, ok := s.accountProjection.(personaPublicationOwner)
	if !ok {
		return nil, personaUnavailable()
	}
	receipt, err := owner.ChangeOwnedPersonaMediaAccess(ctx, d, r, current)
	if err != nil {
		return nil, err
	}
	if receipt == nil {
		return nil, personaUnavailable()
	}
	return &runtimev1.SetLocalAppPersonaMediaAccessResponse{Receipt: receipt}, nil
}

func (s *Service) GetLocalAppPersonaReadiness(ctx context.Context, r *runtimev1.GetLocalAppPersonaReadinessRequest) (*runtimev1.GetLocalAppPersonaReadinessResponse, error) {
	d, current, err := s.personaAdmission(ctx, localappop.IngressPersonaReadiness, localappop.OperationPersonaReadiness, localappop.AppOperationIDPersonaReadiness)
	if err != nil {
		return nil, err
	}
	if r == nil || len(r.ProtoReflect().GetUnknown()) != 0 || !localPersonaID(r.PersonaCharacterId) {
		return nil, status.Error(codes.InvalidArgument, "Invalid Persona.")
	}
	owner, ok := s.accountProjection.(personaPublicationOwner)
	if !ok {
		return nil, personaUnavailable()
	}
	return owner.ReadOwnedPersonaReadiness(ctx, d, r.PersonaCharacterId, current)
}
