package runtimeagent

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func (s *Service) GetAgentPresentationAsset(
	req *runtimev1.GetAgentPresentationAssetRequest,
	stream runtimev1.RuntimeAgentService_GetAgentPresentationAssetServer,
) error {
	if stream == nil || req == nil || strings.TrimSpace(req.GetAgentHandle()) == "" || strings.TrimSpace(req.GetAssetRef()) == "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ctx := stream.Context()
	resolved, _, err := s.resolveLocalAppAgent(
		ctx,
		accountservice.LocalAppOperationPresentationSnapshot,
		req.GetAgentHandle(),
	)
	if err != nil {
		return err
	}

	assetRef := strings.TrimSpace(req.GetAssetRef())
	profile := resolved.entry.GetPresentationProfile()
	resourcePack := resolved.entry.GetResourcePackSelection()
	isAvatar := profile != nil && strings.TrimSpace(profile.GetAvatarAssetRef()) == assetRef
	isBackground := profile != nil && profile.GetBackgroundAssetRef() == assetRef
	isResourcePack := resourcePack != nil && strings.TrimSpace(resourcePack.GetAssetRef()) == assetRef
	if !isAvatar && !isBackground && !isResourcePack {
		return status.Error(codes.NotFound, "presentation asset not found")
	}

	localAgentRef := resolved.identity.LocalAgentRef
	record, exists, err := s.presentationAssetByRef(ctx, localAgentRef, assetRef)
	if err != nil {
		return status.Error(codes.Internal, "read presentation asset")
	}
	if !exists {
		return status.Error(codes.NotFound, "presentation asset not found")
	}
	valid := false
	if isAvatar || isBackground {
		role := runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR
		if isBackground {
			role = runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND
		}
		valid = validCommittedAppearanceAsset(record, localAgentRef, assetRef, role) && (!isAvatar || record.BackendKind == profile.GetBackendKind())
	}
	if isResourcePack {
		valid = validCommittedResourcePackRecord(record, localAgentRef, assetRef, resourcePack)
	}
	if !valid {
		return status.Error(codes.DataLoss, "committed presentation asset integrity mismatch")
	}

	if err := stream.Send(&runtimev1.GetAgentPresentationAssetChunk{
		Payload: &runtimev1.GetAgentPresentationAssetChunk_Metadata{
			Metadata: &runtimev1.AgentPresentationAssetMetadata{
				AssetRef:    record.Ref,
				Role:        record.Role,
				BackendKind: record.BackendKind,
				FileName:    record.FileName,
				MediaType:   record.MediaType,
				Sha256:      record.SHA256,
				ByteLength:  uint64(record.ByteLength),
			},
		},
	}); err != nil {
		return err
	}
	for offset := 0; offset < len(record.Content); offset += presentationAssetStreamChunkBytes {
		end := offset + presentationAssetStreamChunkBytes
		if end > len(record.Content) {
			end = len(record.Content)
		}
		if err := stream.Send(&runtimev1.GetAgentPresentationAssetChunk{
			Payload: &runtimev1.GetAgentPresentationAssetChunk_Chunk{
				Chunk: record.Content[offset:end],
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

func validCommittedResourcePackRecord(
	record *presentationAssetRecord,
	localAgentRef string,
	assetRef string,
	selection *runtimev1.AgentResourcePackSelection,
) bool {
	if record == nil || selection == nil ||
		record.Ref != assetRef || record.LocalAgentRef != localAgentRef ||
		record.Role != runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK ||
		record.BackendKind != runtimev1.AgentPresentationBackendKind_AGENT_PRESENTATION_BACKEND_KIND_UNSPECIFIED ||
		record.ByteLength != len(record.Content) || record.ByteLength <= 0 || record.ByteLength > maxResourcePackArchiveBytes ||
		selection.GetAssetRef() != assetRef || validateResourcePackSelection(selection) != nil {
		return false
	}
	digest := sha256.Sum256(record.Content)
	if record.SHA256 != hex.EncodeToString(digest[:]) {
		return false
	}
	_, err := validatePresentationResourcePackArchive(record.Content)
	return err == nil
}

func validCommittedAppearanceAsset(
	record *presentationAssetRecord,
	localAgentRef string,
	assetRef string,
	role runtimev1.AgentPresentationAssetRole,
) bool {
	limit, _ := presentationAssetSizeLimit(role)
	if record == nil ||
		record.Ref != assetRef ||
		record.LocalAgentRef != localAgentRef ||
		record.Role != role ||
		record.ByteLength != len(record.Content) ||
		record.ByteLength <= 0 ||
		record.ByteLength > limit {
		return false
	}
	digest := sha256.Sum256(record.Content)
	return record.SHA256 == hex.EncodeToString(digest[:])
}
