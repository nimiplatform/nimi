package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

// SlotMinimumRoutePolicy derives the minimum RoutePolicyConstraint declared by
// the verified installation's nimi.app.yaml ai_slots entry for (appID, slotID).
// Request route_policy values may only tighten, never relax, this floor.
func (s *Service) SlotMinimumRoutePolicy(ctx context.Context, appID, slotID string) runtimev1.RoutePolicyConstraint {
	if s == nil || s.localAppKernel == nil {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
	}
	trimmedAppID := strings.TrimSpace(appID)
	trimmedSlotID := strings.TrimSpace(slotID)
	if trimmedSlotID == "" {
		trimmedSlotID = "main"
	}
	if trimmedAppID == "" {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
	}
	// If the caller carries an exact authorized Local App registration subject,
	// bind policy resolution strictly to that caller's exact registration —
	// never fall through to other installs or source classes of the same appID.
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok && strings.TrimSpace(decision.RegisteredAppSubject) != "" {
		reg, err := s.localAppKernel.Registrations().GetBySubject(ctx, decision.RegisteredAppSubject)
		if err != nil || reg.State != localappkernel.RegistrationStateActive {
			return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
		}
		policy, _ := slotPolicyFromRegistration(reg, trimmedSlotID)
		return policy
	}
	// Check committed installed releases (verified and user-imported).
	for _, class := range []localappkernel.SourceClass{localappkernel.SourceClassVerified, localappkernel.SourceClassUserImported} {
		release, err := s.localAppKernel.PackageLifecycle().GetCommittedRelease(ctx, trimmedAppID, class)
		if err != nil {
			continue
		}
		reg, err := s.localAppKernel.Registrations().GetActiveByHandle(ctx, release.RegistrationHandle)
		if err != nil {
			continue
		}
		if policy, found := slotPolicyFromRegistration(reg, trimmedSlotID); found {
			return policy
		}
	}
	// Check active local-development registrations for this AppID.
	statuses, err := s.localAppKernel.Registrations().ListStatuses(ctx)
	if err == nil {
		for _, st := range statuses {
			if st.State != localappkernel.RegistrationStateActive || st.AppID != trimmedAppID {
				continue
			}
			reg, regErr := s.localAppKernel.Registrations().GetActiveByHandle(ctx, st.RegistrationHandle)
			if regErr != nil {
				continue
			}
			if policy, found := slotPolicyFromRegistration(reg, trimmedSlotID); found {
				return policy
			}
		}
	}
	return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
}

// DeclaredTunnelRoutes returns the declared remote_access.routes from the
// verified installation's nimi.app.yaml for the exact registration handle.
func (s *Service) DeclaredTunnelRoutes(ctx context.Context, registrationHandle string) ([]*runtimev1.RemoteTunnelRouteRule, error) {
	if s == nil || s.localAppKernel == nil {
		return nil, nil
	}
	reg, err := s.localAppKernel.Registrations().GetActiveByHandle(ctx, strings.TrimSpace(registrationHandle))
	if err != nil {
		return nil, err
	}
	decl, ok := loadDeclarationFromRegistration(reg)
	if !ok || decl.RemoteAccess == nil || decl.RemoteAccess.Mode != "pc-app-tunnel" || len(decl.RemoteAccess.Routes) == 0 {
		return nil, nil
	}
	out := make([]*runtimev1.RemoteTunnelRouteRule, 0, len(decl.RemoteAccess.Routes))
	indexByPath := make(map[string]int, len(decl.RemoteAccess.Routes))
	for _, route := range decl.RemoteAccess.Routes {
		if idx, exists := indexByPath[route.Path]; exists {
			existing := out[idx]
			existing.Websocket = existing.Websocket || route.IsWebSocket()
			if len(route.Methods) > 0 {
				seen := make(map[string]struct{}, len(existing.Methods)+len(route.Methods))
				for _, m := range existing.Methods {
					seen[m] = struct{}{}
				}
				for _, m := range route.Methods {
					if _, dup := seen[m]; !dup {
						seen[m] = struct{}{}
						existing.Methods = append(existing.Methods, m)
					}
				}
			}
			continue
		}
		indexByPath[route.Path] = len(out)
		out = append(out, &runtimev1.RemoteTunnelRouteRule{
			Path:      route.Path,
			Methods:   append([]string(nil), route.Methods...),
			Websocket: route.IsWebSocket(),
		})
	}
	return out, nil
}

func slotPolicyFromRegistration(reg localappkernel.Registration, slotID string) (runtimev1.RoutePolicyConstraint, bool) {
	decl, ok := loadDeclarationFromRegistration(reg)
	if !ok {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, false
	}
	for _, slot := range decl.AISlots {
		if slot.SlotID == slotID {
			if slot.RequiresLocalOnly() {
				return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY, true
			}
			return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, true
		}
	}
	return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, false
}

func loadDeclarationFromRegistration(reg localappkernel.Registration) (nimiapppackage.ParsedDeclaration, bool) {
	candidates := make([]string, 0, 2)
	if path := strings.TrimSpace(reg.ManifestPath); path != "" && filepath.IsAbs(path) {
		candidates = append(candidates, path)
	}
	if root := strings.TrimSpace(reg.ProjectRoot); root != "" && filepath.IsAbs(root) {
		candidates = append(candidates, filepath.Join(root, "nimi.app.yaml"))
	}
	for _, candidate := range candidates {
		raw, err := os.ReadFile(candidate)
		if err != nil {
			continue
		}
		parsed, _, err := nimiapppackage.ParseDeclarationDocument(raw)
		if err == nil {
			return parsed, true
		}
	}
	return nimiapppackage.ParsedDeclaration{}, false
}
