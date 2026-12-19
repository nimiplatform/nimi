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
	isMotion := profile.GetMotionAssetRef() == assetRef
	isBackground := profile != nil && profile.GetBackgroundAssetRef() == assetRef
	isResourcePack := resourcePack != nil && strings.TrimSpace(resourcePack.GetAssetRef()) == assetRef
	if !isAvatar && !isMotion && !isBackground && !isResourcePack {
		return status.Error(codes.NotFound, "presentation asset not found")
	}

	localAgentRef := resolved.identity.LocalAgentRef
	var record *presentationAssetRecord
	if isAvatar || isMotion {
		// Validate and load once so avatar/motion reads do not double-read multi-megabyte SQLite BLOBs.
		body, motion, err := s.validatedWork(ctx, localAgentRef, profile, nil)
		if err != nil {
			if status.Code(err) != codes.InvalidArgument {
				return status.Error(codes.Internal, "read presentation asset")
			}
			exists, existsErr := s.presentationAssetExists(ctx, localAgentRef, assetRef)
			if existsErr != nil {
				return status.Error(codes.Internal, "read presentation asset")
			}
			if !exists {
				return status.Error(codes.NotFound, "presentation asset not found")
			}
			return status.Error(codes.DataLoss, "committed presentation asset integrity mismatch")
		}
		asset := body
		if isMotion {
			asset = motion
		}
		if asset == nil {
			return status.Error(codes.NotFound, "presentation asset not found")
		}
		record = &presentationAssetRecord{
			Ref:           asset.ref,
			LocalAgentRef: localAgentRef,
			Role:          asset.role,
			ContentFormat: asset.contentFormat,
			FileName:      asset.fileName,
			MediaType:     asset.mediaType,
			SHA256:        asset.sha256,
			ByteLength:    len(asset.content),
			Content:       asset.content,
		}
	} else {
		var exists bool
		record, exists, err = s.presentationAssetByRef(ctx, localAgentRef, assetRef)
		if err != nil {
			return status.Error(codes.Internal, "read presentation asset")
		}
		if !exists {
			return status.Error(codes.NotFound, "presentation asset not found")
		}
		valid := false
		if isBackground {
			valid = validCommittedAppearanceAsset(record, localAgentRef, assetRef, backgroundRole) && record.ContentFormat == runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_IMAGE && validatePresentationImage(strings.ToLower(record.FileName), record.MediaType, record.Content) == nil
		}
		if isResourcePack {
			valid = validCommittedResourcePackRecord(record, localAgentRef, assetRef, resourcePack)
		}
		if !valid {
			return status.Error(codes.DataLoss, "committed presentation asset integrity mismatch")
		}
	}

	if err := stream.Send(&runtimev1.GetAgentPresentationAssetChunk{
		Payload: &runtimev1.GetAgentPresentationAssetChunk_Metadata{
			Metadata: &runtimev1.AgentPresentationAssetMetadata{
				AssetRef:      record.Ref,
				Role:          record.Role,
				ContentFormat: record.ContentFormat,
				FileName:      record.FileName,
				MediaType:     record.MediaType,
				Sha256:        record.SHA256,
				ByteLength:    uint64(record.ByteLength),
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
		record.ContentFormat != runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_UNSPECIFIED ||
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
