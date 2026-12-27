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

// Only a binding on this exact work or an upload staged for it is eligible.
// Other uses of the same public file never imply management authority.
func (s *Service) inspectPersonaMedia(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.InspectLocalAppPersonaMediaRequest, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, realmSourceMaterializationCredentialLease, error) {
	cred, work, err := s.capturePersonaWork(ctx, d, req.PersonaCharacterId, req.BaseContentHash, req.BaseContentRevision, current)
	if err != nil {
		return nil, cred, err
	}
	r, err := s.getPersonaResource(ctx, cred, req.ResourceId)
	if err != nil {
		return nil, cred, err
	}
	deny := status.Error(codes.PermissionDenied, "This resource is unavailable for the selected Persona.")
	if r.ID != req.ResourceId || r.ResourceType != mediaKind(req.Role) || r.WorldID != "" && r.WorldID != work.WorldID ||
		!oneOfText(r.DeliveryAccess, "PUBLIC", "SIGNED") {
		return nil, cred, deny
	}
	owned := r.ControllerKind == "ACCOUNT" && r.ControllerID == d.AccountID
	if r.ControllerKind == "WORLD" && r.ControllerID == work.WorldID && work.declares(req.Role, r.ID) {
		if err := current(); err != nil {
			return nil, cred, err
		}
		var world struct{ ID, CreatorID string }
		if err := s.personaResourceRequest(ctx, cred, "WorldCoreController_getWorldCore", realmUnaryRequestJSON{Path: map[string]any{"worldId": work.WorldID}}, &world); err != nil {
			return nil, cred, err
		}
		owned = world.ID == work.WorldID && world.CreatorID == d.AccountID
	}
	if !owned || !work.declares(req.Role, r.ID) && r.SourceRef != personaAssetBinding(work.ID, req.Role, r.HashSHA256) {
		return nil, cred, deny
	}
	if err := current(); err != nil {
		return nil, cred, err
	}
	result, err := r.receipt(req.Role)
	return result, cred, err
}

func (s *Service) InspectOwnedPersonaMedia(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.InspectLocalAppPersonaMediaRequest, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	result, _, err := s.inspectPersonaMedia(ctx, d, req, current)
	return result, err
}

func mediaAccessConflict() error {
	return grpcerr.WithReasonCode(codes.Aborted, runtimev1.ReasonCode_REALM_CONFLICT)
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
	if !previous.Ready || previous.GetPublicationGeneration() != req.ExpectedPublicationGeneration ||
		previous.DeliveryAccess != req.ExpectedAccess || previous.Sha256 != req.Sha256 {
		return nil, mediaAccessConflict()
	}
	body, _ := json.Marshal(map[string]any{
		"deliveryAccess":                req.DeliveryAccess,
		"expectedPublicationGeneration": req.ExpectedPublicationGeneration,
	})
	var next personaResource
	if err := current(); err != nil {
		return nil, err
	}
	writeErr := s.personaResourceRequest(ctx, cred, "updateResource", realmUnaryRequestJSON{Path: map[string]any{"resourceId": req.ResourceId}, Body: body}, &next)
	if writeErr != nil {
		if reason, ok := grpcerr.ExtractReasonCode(writeErr); !ok || reason != runtimev1.ReasonCode_REALM_UNAVAILABLE {
			return nil, writeErr
		}
	} else if next.ID != req.ResourceId || next.DeliveryAccess != req.DeliveryAccess || next.ResourceType != mediaKind(req.Role) || next.HashSHA256 != strings.TrimPrefix(req.Sha256, "sha256:") ||
		next.MimeType != previous.MediaType || next.SizeBytes != int64(previous.SizeBytes) {
		return nil, status.Error(codes.FailedPrecondition, "Unconfirmed resource change.")
	}
	if err := current(); err != nil {
		return nil, err
	}
	// A PATCH receipt can still say PUBLISHING or REVOKING. Revalidate
	// custody on a fresh read before disclosing any result.
	observed, err := s.InspectOwnedPersonaMedia(ctx, d, probe, current)
	if err != nil {
		return nil, err
	}
	// A lost reply does not establish that Realm accepted the change. Only
	// return an independently verified delivery, never repeat the PATCH.
	if writeErr != nil && (!observed.Ready || observed.DeliveryAccess != req.DeliveryAccess) {
		return nil, writeErr
	}
	if observed.Sha256 != req.Sha256 || observed.DeliveryAccess != req.DeliveryAccess ||
		observed.MediaType != previous.MediaType || observed.SizeBytes != previous.SizeBytes {
		return nil, mediaAccessConflict()
	}
	if observed.Ready {
		if req.ExpectedAccess != req.DeliveryAccess && observed.GetPublicationGeneration() <= req.ExpectedPublicationGeneration ||
			req.ExpectedAccess == req.DeliveryAccess && observed.GetPublicationGeneration() != req.ExpectedPublicationGeneration {
			return nil, mediaAccessConflict()
		}
	}
	return observed, nil
}
