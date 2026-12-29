package account

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// @nimi-authority: rule.nimi.runtime.protected-session.persona-media
// Only a binding on this exact work or an upload staged for it is eligible.
// Other uses of the same public file never imply management authority.
func (s *Service) InspectOwnedPersonaMedia(ctx context.Context, d LocalAppCallerDecision, req *runtimev1.InspectLocalAppPersonaMediaRequest, current func() error) (*runtimev1.LocalAppPersonaMediaReceipt, error) {
	cred, work, err := s.capturePersonaWork(ctx, d, req.PersonaCharacterId, req.BaseContentHash, req.BaseContentRevision, current)
	if err != nil {
		return nil, err
	}
	var r personaResource
	if err := s.personaResourceRequest(ctx, cred, "inspectPersonaMedia", realmUnaryRequestJSON{
		Path:  map[string]any{"personaCharacterId": work.ID, "resourceId": req.ResourceId},
		Query: map[string]any{"role": req.Role, "baseContentHash": req.BaseContentHash, "baseContentRevision": float64(req.BaseContentRevision)},
	}, &r); err != nil {
		return nil, err
	}
	deny := status.Error(codes.PermissionDenied, "This resource is unavailable for the selected Persona.")
	if r.ID != req.ResourceId || r.ResourceType != mediaKind(req.Role) || r.WorldID != "" && r.WorldID != work.WorldID ||
		!oneOfText(r.DeliveryAccess, "PUBLIC", "SIGNED") {
		return nil, deny
	}
	declared := work.declares(req.Role, r.ID)
	owned := r.ControllerKind == "ACCOUNT" && r.ControllerID == d.AccountID
	if r.ControllerKind == "WORLD" && r.ControllerID == work.WorldID && declared {
		if err := current(); err != nil {
			return nil, err
		}
		var world struct{ ID, CreatorID string }
		if err := s.personaResourceRequest(ctx, cred, "WorldCoreController_getWorldCore", realmUnaryRequestJSON{Path: map[string]any{"worldId": work.WorldID}}, &world); err != nil {
			return nil, err
		}
		owned = world.ID == work.WorldID && world.CreatorID == d.AccountID
	}
	if !owned {
		return nil, deny
	}
	result, err := r.receipt(req.Role)
	if err != nil {
		return nil, err
	}
	if !declared && r.SourceRef != personaAssetBinding(d.RegisteredAppSubject, work, req.Role, strings.TrimPrefix(result.Sha256, "sha256:")) {
		return nil, deny
	}
	if err := current(); err != nil {
		return nil, err
	}
	return result, nil
}
