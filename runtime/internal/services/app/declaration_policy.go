package app

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

// The bool distinguishes an unrestricted slot from an unavailable declaration.
func (s *Service) SlotMinimumRoutePolicy(ctx context.Context, appID, slotID string) (runtimev1.RoutePolicyConstraint, bool) {
	const unrestricted = runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
	if s == nil || s.localAppKernel == nil || appID == "" {
		return unrestricted, false
	}
	store := s.localAppKernel.Registrations()
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		reg, err := store.GetBySubject(ctx, decision.RegisteredAppSubject)
		if err != nil || reg.State != localappkernel.RegistrationStateActive || reg.AppID != appID ||
			reg.SourceGeneration != decision.SourceGeneration || reg.DeclarationGeneration != decision.DeclarationGeneration {
			return unrestricted, false
		}
		return s.registrationSlotPolicy(ctx, reg, slotID)
	}

	// Shared management considers usable sources. A removed project or manifest
	// cannot execute; a malformed or unreadable file still
	// blocks the management decision. A direct caller always binds above.
	statuses, err := store.ListStatuses(ctx)
	if err != nil {
		return unrestricted, false
	}
	minimum := unrestricted
	for _, st := range statuses {
		if st.AppID != appID || !st.CurrentHostBound || st.State != localappkernel.RegistrationStateActive {
			continue
		}
		reg, err := store.GetActiveByHandle(ctx, st.RegistrationHandle)
		if err != nil {
			return unrestricted, false
		}
		policy, known := s.registrationSlotPolicy(ctx, reg, slotID)
		if !known {
			if reg.SourceClass == localappkernel.SourceClassLocalDevelopment {
				if _, err := os.Stat(reg.ManifestPath); os.IsNotExist(err) {
					continue
				}
			}
			return unrestricted, false
		}
		if policy != unrestricted {
			minimum = policy
		}
	}
	return minimum, true
}

func (s *Service) registrationSlotPolicy(ctx context.Context, reg localappkernel.Registration, slotID string) (runtimev1.RoutePolicyConstraint, bool) {
	// Remote registrations carry an admitted source revision and capability
	// references, not an installed PC manifest. Never borrow a PC installation.
	if reg.SourceClass == localappkernel.SourceClassRemote {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, true
	}
	decl, ok := s.loadDeclarationFromRegistration(ctx, reg)
	if ok && decl.SlotRequiresLocalOnly(slotID) {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY, true
	}
	return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, ok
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
	decl, ok := s.loadDeclarationFromRegistration(ctx, reg)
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

func (s *Service) loadDeclarationFromRegistration(ctx context.Context, reg localappkernel.Registration) (nimiapppackage.ParsedDeclaration, bool) {
	var empty nimiapppackage.ParsedDeclaration
	if reg.SourceClass == localappkernel.SourceClassLocalDevelopment || reg.SourceRef == "platform-app:"+reg.AppID {
		if !filepath.IsAbs(reg.ManifestPath) {
			return empty, false
		}
		raw, err := os.ReadFile(reg.ManifestPath)
		if err != nil {
			return empty, false
		}
		decl, _, err := nimiapppackage.ParseDeclarationDocument(raw)
		if err != nil || decl.AppID != reg.AppID || decl.AppAccess == nil || !slices.Equal(*decl.AppAccess, reg.RawDeclaration) {
			return empty, false
		}
		return decl, true
	}
	packages := s.localAppKernel.PackageLifecycle()
	release, err := packages.GetCommittedRelease(ctx, reg.AppID, reg.SourceClass)
	if err != nil || release.RegistrationHandle != reg.RegistrationHandle || release.ImmutableLineageID != reg.ImmutableLineageID || release.PayloadRootDigest != reg.PayloadRootDigest {
		return empty, false
	}
	raw, err := packages.ReadAppInfo(ctx, reg.RegistrationHandle, release.ReleaseRef)
	if err != nil {
		return empty, false
	}
	info, err := nimiapppackage.ParseAppInfo(raw)
	if err != nil || info.AppID != reg.AppID || info.Version != release.Version || !slices.Equal(info.AppAccess, reg.RawDeclaration) {
		return empty, false
	}
	return nimiapppackage.ParsedDeclaration{AISlots: info.AISlots, RemoteAccess: info.RemoteAccess}, true
}
