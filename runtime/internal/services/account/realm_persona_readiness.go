package account

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const personaReadinessOperation = "WorldCoreController_getPersonaCharacterReadiness"

type personaReadinessWire struct {
	SourceRef       struct{ Kind, ID, OwnerAccountID, WorldID, SourceHash string }
	ContentHash     string
	ContentRevision *uint32
	Validity        struct {
		Status string
		Issues []struct{ Path, Code, Message string }
	}
	MaterializationReadiness struct {
		Status   string
		Blockers []struct{ Path, Code, Message string }
	}
	PublicMediaIssues []struct{ Path, RefID, Code string }
	DiscoveryBlockers []string
	PacketBlockers    []string
}

func projectPersonaReadiness(raw json.RawMessage, id, owner string) (*runtimev1.GetLocalAppPersonaReadinessResponse, error) {
	invalid := status.Error(codes.FailedPrecondition, "Invalid Persona readiness response.")
	var wire personaReadinessWire
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if !json.Valid(raw) || decoder.Decode(&wire) != nil {
		return nil, invalid
	}
	source := wire.SourceRef
	if source.Kind != "personaCharacter" || source.ID != id || owner == "" || source.OwnerAccountID != owner {
		return nil, status.Error(codes.PermissionDenied, "Unexpected Persona source.")
	}
	if !localAppPersonaHashPattern.MatchString(source.SourceHash) || !text(source.WorldID, true, 512) || !localAppPersonaHashPattern.MatchString(wire.ContentHash) || wire.ContentRevision == nil ||
		!oneOfText(wire.Validity.Status, "valid", "invalid") || wire.Validity.Issues == nil || wire.MaterializationReadiness.Blockers == nil ||
		!oneOfText(wire.MaterializationReadiness.Status, "ready", "blocked", "invalid") ||
		(wire.Validity.Status == "valid" && len(wire.Validity.Issues) != 0) || (wire.MaterializationReadiness.Status == "ready" && len(wire.MaterializationReadiness.Blockers) != 0) ||
		wire.PublicMediaIssues == nil || wire.PacketBlockers == nil || wire.DiscoveryBlockers == nil ||
		len(wire.PublicMediaIssues) > 4096 || len(wire.DiscoveryBlockers) > 3 || len(wire.PacketBlockers) > 32 {
		return nil, invalid
	}
	result := &runtimev1.GetLocalAppPersonaReadinessResponse{
		PersonaCharacterId: id, WorldId: source.WorldID, SourceHash: source.SourceHash, ContentRevision: *wire.ContentRevision, ContentHash: wire.ContentHash,
		ValidityStatus: wire.Validity.Status, CoverageStatus: wire.MaterializationReadiness.Status, DiscoveryBlockers: wire.DiscoveryBlockers, PacketBlockers: wire.PacketBlockers,
	}
	for _, issue := range wire.PublicMediaIssues {
		if !oneOfText(issue.Code, "resource_unavailable", "resource_not_ready", "resource_type_mismatch", "resource_purpose_invalid", "resource_environment_mismatch", "resource_not_public", "resource_not_published", "resource_rendition_unavailable") ||
			!text(issue.Path, true, 512) || !text(issue.RefID, true, 512) || strings.ContainsAny(issue.RefID, "?#") {
			return nil, invalid
		}
		result.PublicMediaIssues = append(result.PublicMediaIssues, &runtimev1.LocalAppPersonaMediaIssue{Path: issue.Path, RefId: issue.RefID, Code: issue.Code})
	}
	for _, v := range wire.DiscoveryBlockers {
		if !oneOfText(v, "source_not_public", "world_not_public", "source_withdrawn") {
			return nil, invalid
		}
	}
	for _, v := range wire.PacketBlockers {
		if !oneOfText(v, "source_withdrawn", "world_access_denied", "source_invalid", "profile_incomplete", "source_not_ready", "character_declaration_missing", "world_declaration_missing", "media_unavailable", "dependency_invalid") {
			return nil, invalid
		}
	}
	return result, nil
}

// Only the authority can compare the account member of a complete V3 source
// identity. Never let the requesting application choose the account.
func (s *Service) readPersonaReadiness(ctx context.Context, cred realmSourceMaterializationCredentialLease, id, owner string) (*runtimev1.GetLocalAppPersonaReadinessResponse, error) {
	var raw json.RawMessage
	err := s.personaResourceRequest(ctx, cred, personaReadinessOperation, realmUnaryRequestJSON{Path: map[string]any{"personaCharacterId": id}}, &raw)
	if err != nil {
		return nil, err
	}
	return projectPersonaReadiness(raw, id, owner)
}

// @nimi-authority: rule.nimi.runtime.protected-session.persona-media
func (s *Service) ReadOwnedPersonaReadiness(ctx context.Context, d LocalAppCallerDecision, id string, current func() error) (*runtimev1.GetLocalAppPersonaReadinessResponse, error) {
	if err := current(); err != nil {
		return nil, err
	}
	cred, err := s.captureRealmSourceMaterializationCredential(ctx, d.AccountID)
	if err != nil || cred.lease.Generation != d.AccountGeneration {
		return nil, status.Error(codes.PermissionDenied, "Account changed.")
	}
	result, err := s.readPersonaReadiness(ctx, cred, id, d.AccountID)
	if err != nil {
		return nil, err
	}
	if err := current(); err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Service) checkPublicPersonaSource(ctx context.Context, accountID string, source RealmSourceMaterializationSourceRefV3) (bool, error) {
	cred, err := s.captureRealmSourceMaterializationCredential(ctx, accountID)
	if err != nil {
		return false, err
	}
	ready, err := s.readPersonaReadiness(ctx, cred, source.ID, source.OwnerAccountID)
	if err != nil {
		return false, err
	}
	if ready.WorldId != source.WorldID || ready.SourceHash != source.SourceHash {
		return false, fmt.Errorf("Persona edition changed during review")
	}
	return ready.ValidityStatus == "valid" && ready.CoverageStatus == "ready" && len(ready.PublicMediaIssues) == 0 && len(ready.PacketBlockers) == 0, nil
}
