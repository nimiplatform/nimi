package account

import (
	"context"
	"encoding/json"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// The public receipt deliberately omits ownership and upload identity.
// Keep them until the write and independent read have both been verified.
type personaMediaInspection struct {
	receipt     *runtimev1.LocalAppPersonaMediaReceipt
	resource    personaResource
	workWorldID string
	declared    bool
}

// Only a binding on this exact work or an upload staged for it is eligible.
// Other uses of the same public file never imply management authority.
func (s *Service) inspectPersonaMedia(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.InspectLocalAppPersonaMediaRequest, current func() error) (*personaMediaInspection, realmSourceMaterializationCredentialLease, error) {
	cred, work, err := s.capturePersonaWork(ctx, d, req.PersonaCharacterId, req.BaseContentHash, req.BaseContentRevision, current)
	if err != nil {
		return nil, cred, err
	}
	var r personaResource
	if err := s.personaResourceRequest(ctx, cred, "inspectPersonaMedia", realmUnaryRequestJSON{
		Path:  map[string]any{"personaCharacterId": work.ID, "resourceId": req.ResourceId},
		Query: map[string]any{"role": req.Role, "baseContentHash": req.BaseContentHash, "baseContentRevision": float64(req.BaseContentRevision)},
	}, &r); err != nil {
		return nil, cred, err
	}
	deny := status.Error(codes.PermissionDenied, "This resource is unavailable for the selected Persona.")
	if r.ID != req.ResourceId || r.ResourceType != mediaKind(req.Role) || r.WorldID != "" && r.WorldID != work.WorldID ||
		!oneOfText(r.DeliveryAccess, "PUBLIC", "SIGNED") {
		return nil, cred, deny
	}
	declared := work.declares(req.Role, r.ID)
	owned := r.ControllerKind == "ACCOUNT" && r.ControllerID == d.AccountID
	if r.ControllerKind == "WORLD" && r.ControllerID == work.WorldID && declared {
		if err := current(); err != nil {
			return nil, cred, err
		}
		var world struct{ ID, CreatorID string }
		if err := s.personaResourceRequest(ctx, cred, "WorldCoreController_getWorldCore", realmUnaryRequestJSON{Path: map[string]any{"worldId": work.WorldID}}, &world); err != nil {
			return nil, cred, err
		}
		owned = world.ID == work.WorldID && world.CreatorID == d.AccountID
	}
	if !owned {
		return nil, cred, deny
	}
	result, err := r.receipt(req.Role)
	if err != nil {
		return nil, cred, err
	}
	if !declared && r.SourceRef != personaAssetBinding(d.RegisteredAppSubject, work, req.Role, strings.TrimPrefix(result.Sha256, "sha256:")) {
		return nil, cred, deny
	}
	if err := current(); err != nil {
		return nil, cred, err
	}
	return &personaMediaInspection{receipt: result, resource: r, workWorldID: work.WorldID, declared: declared}, cred, nil
}

func (s *Service) InspectOwnedPersonaMedia(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.InspectLocalAppPersonaMediaRequest, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	result, _, err := s.inspectPersonaMedia(ctx, d, req, current)
	if err != nil {
		return nil, err
	}
	return result.receipt, nil
}

func mediaAccessConflict() error {
	return grpcerr.WithReasonCode(codes.Aborted, runtimev1.ReasonCode_REALM_CONFLICT)
}

// Changing delivery can advance the generation once. It cannot move the
// resource to a different controller, source or upload, even for the same owner.
func (previous *personaMediaInspection) matchesChange(req *runtimev1.SetLocalAppPersonaMediaAccessRequest, next personaResource) bool {
	before := previous.resource
	if next.ID != before.ID || next.ResourceType != before.ResourceType || next.Status != "READY" ||
		next.ControllerKind != before.ControllerKind || next.ControllerID != before.ControllerID ||
		next.WorldID != before.WorldID || next.SourceRef != before.SourceRef ||
		next.HashSHA256 != before.HashSHA256 || next.MimeType != before.MimeType || next.SizeBytes != before.SizeBytes ||
		next.DeliveryAccess != req.DeliveryAccess {
		return false
	}
	upload, updated := before.DeliveryStatus.Upload, next.DeliveryStatus.Upload
	if (upload == nil) != (updated == nil) || upload != nil && (updated.RequestID != upload.RequestID || updated.State != "COMMITTED") {
		return false
	}
	expected := int64(req.ExpectedPublicationGeneration)
	if req.ExpectedAccess != req.DeliveryAccess {
		if next.PublicationGeneration == nil {
			return oneOfText(next.DeliveryStatus.State, "PUBLISHING", "REVOKING")
		}
		expected++
	}
	return next.PublicationGeneration != nil && int64(*next.PublicationGeneration) == expected
}

// @nimi-authority: rule.nimi.runtime.protected-session.persona-media
func (s *Service) ChangeOwnedPersonaMediaAccess(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.SetLocalAppPersonaMediaAccessRequest, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	if req == nil || !req.Confirmed || req.ExpectedPublicationGeneration < 1 || !oneOfText(req.ExpectedAccess, "SIGNED", "PUBLIC") || !oneOfText(req.DeliveryAccess, "SIGNED", "PUBLIC") {
		return nil, status.Error(codes.InvalidArgument, "Confirm a single delivery policy change.")
	}
	probe := &runtimev1.InspectLocalAppPersonaMediaRequest{PersonaCharacterId: req.PersonaCharacterId, BaseContentHash: req.BaseContentHash, BaseContentRevision: req.BaseContentRevision, Role: req.Role, ResourceId: req.ResourceId}
	previous, cred, err := s.inspectPersonaMedia(ctx, d, probe, current)
	if err != nil {
		return nil, err
	}
	// Re-reading can only invalidate the user's decision. Never substitute
	// a freshly observed generation for the one confirmed in the request.
	if !previous.receipt.Ready || previous.receipt.GetPublicationGeneration() != req.ExpectedPublicationGeneration ||
		previous.receipt.DeliveryAccess != req.ExpectedAccess || previous.receipt.Sha256 != req.Sha256 {
		return nil, mediaAccessConflict()
	}
	body, _ := json.Marshal(map[string]any{
		"role":                          req.Role,
		"baseContentHash":               req.BaseContentHash,
		"baseContentRevision":           req.BaseContentRevision,
		"hashSha256":                    strings.TrimPrefix(req.Sha256, "sha256:"),
		"expectedAccess":                req.ExpectedAccess,
		"deliveryAccess":                req.DeliveryAccess,
		"expectedPublicationGeneration": req.ExpectedPublicationGeneration,
	})
	var next personaResource
	if err := current(); err != nil {
		return nil, err
	}
	writeErr := s.personaResourceRequest(ctx, cred, "changePersonaMediaAccess", realmUnaryRequestJSON{
		Path: map[string]any{"personaCharacterId": req.PersonaCharacterId, "resourceId": req.ResourceId}, Body: body,
	}, &next)
	if writeErr != nil {
		if reason, ok := grpcerr.ExtractReasonCode(writeErr); !ok || reason != runtimev1.ReasonCode_REALM_UNAVAILABLE {
			return nil, writeErr
		}
	} else if _, err := next.receipt(req.Role); err != nil || !previous.matchesChange(req, next) {
		return nil, invalidPersonaResponse()
	}
	if err := current(); err != nil {
		return nil, err
	}
	// A PATCH receipt can still say PUBLISHING or REVOKING. Revalidate
	// custody on a fresh read before disclosing any result.
	observed, _, err := s.inspectPersonaMedia(ctx, d, probe, current)
	if err != nil {
		return nil, err
	}
	// A lost reply does not establish that Realm accepted the change. Only
	// return an independently verified delivery, never repeat the PATCH.
	if writeErr != nil && (!observed.receipt.Ready || observed.receipt.DeliveryAccess != req.DeliveryAccess) {
		return nil, writeErr
	}
	if observed.workWorldID != previous.workWorldID || observed.declared != previous.declared ||
		!previous.matchesChange(req, observed.resource) {
		return nil, mediaAccessConflict()
	}
	return observed.receipt, nil
}
