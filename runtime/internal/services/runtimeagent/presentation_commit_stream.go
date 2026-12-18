package runtimeagent

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type presentationStreamAssetAccumulator struct {
	role           runtimev1.AgentPresentationAssetRole
	roleLabel      string
	fileName       string
	mediaType      string
	expectedSHA    string
	expectedLength uint64
	buf            []byte
	hasher         hash.Hash
}

func (s *Service) CommitLocalAppAgentPresentation(stream runtimev1.RuntimeAgentService_CommitLocalAppAgentPresentationServer) error {
	if stream == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ctx := stream.Context()
	first, err := stream.Recv()
	if err != nil {
		if errors.Is(err, io.EOF) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		return err
	}
	meta := first.GetMetadata()
	if meta.GetIntent() == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	resolved, _, err := s.resolveLocalAppAgent(ctx, accountservice.LocalAppOperationCommitPresentation, meta.GetAgentHandle())
	if err != nil {
		return err
	}

	accumulators, err := presentationStreamAssets(meta.GetImportedAssets())
	if err != nil {
		return err
	}

	for {
		frame, recvErr := stream.Recv()
		if errors.Is(recvErr, io.EOF) {
			break
		}
		if recvErr != nil {
			return recvErr
		}
		chunk := frame.GetChunk()
		if chunk == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		idx := chunk.GetAssetIndex()
		if idx >= uint32(len(accumulators)) {
			return presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
				"structure", "", "", "",
				"Presentation asset chunk index is out of range.",
				"select_presentation_asset_again",
			)
		}
		acc := accumulators[idx]
		data := chunk.GetData()
		if len(data) == 0 {
			return presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
				"structure", acc.roleLabel, acc.mediaType, "",
				"Presentation asset chunk is empty.",
				"select_presentation_asset_again",
			)
		}
		if len(data) > presentationAssetStreamChunkBytes {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		if uint64(len(acc.buf))+uint64(len(data)) > acc.expectedLength {
			return presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH,
				"integrity", acc.roleLabel, acc.mediaType, "",
				"Presentation asset stream exceeded its declared byte length.",
				"select_presentation_asset_again",
			)
		}
		acc.buf = append(acc.buf, data...)
		_, _ = acc.hasher.Write(data)
	}

	importedAssets := make(map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset, len(accumulators))
	for _, acc := range accumulators {
		if uint64(len(acc.buf)) != acc.expectedLength {
			return presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH,
				"integrity", acc.roleLabel, acc.mediaType, "",
				"Presentation asset stream ended before the declared byte length.",
				"select_presentation_asset_again",
			)
		}
		actualSHA := hex.EncodeToString(acc.hasher.Sum(nil))
		if actualSHA != acc.expectedSHA {
			return presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH,
				"integrity", acc.roleLabel, acc.mediaType, "",
				"Presentation asset integrity does not match the imported material.",
				"select_presentation_asset_again",
			)
		}
		asset, err := validateCompletedPresentationAsset(resolved.identity.LocalAgentRef, acc.role, acc.fileName, acc.mediaType, actualSHA, acc.buf)
		if err != nil {
			return err
		}
		importedAssets[acc.role] = asset
	}

	intent := meta.GetIntent()
	profile, previous, resourcePack, revision, err := s.commitAgentPresentation(ctx, resolved.identity, resolved.decision.AppID, meta.GetExpectedPresentationRevision(), agentPresentationMutation{
		patch:              localAppPresentationIntentPatch(intent),
		selectResourcePack: intent.GetSelectImportedResourcePack(),
		clearResourcePack:  intent.GetClearResourcePackSelection(),
		importedAssets:     importedAssets,
	})
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return localAppAgentAccessDenied()
		}
		return err
	}
	return stream.SendAndClose(&runtimev1.LocalAppAgentCommitPresentationResponse{
		Projection: localAppPresentationProjection(profile, previous, resourcePack, revision),
	})
}

func presentationStreamAssets(descriptors []*runtimev1.AgentPresentationAssetDescriptor) ([]*presentationStreamAssetAccumulator, error) {
	if len(descriptors) > maxPresentationImportedAssets {
		return nil, presentationValidationError(
			runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
			"structure", "", "", "",
			"Presentation commit accepts at most three imported assets.",
			"select_presentation_asset_again",
		)
	}
	seenRoles := make(map[runtimev1.AgentPresentationAssetRole]bool, len(descriptors))
	accumulators := make([]*presentationStreamAssetAccumulator, len(descriptors))
	for i, desc := range descriptors {
		if desc == nil {
			return nil, presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
				"structure", "", "", "",
				"Presentation asset descriptor is missing.",
				"select_presentation_asset_again",
			)
		}
		role := desc.GetRole()
		roleLabel := presentationAssetRoleLabel(role)
		limit, validRole := presentationAssetSizeLimit(role)
		mediaType := strings.ToLower(strings.TrimSpace(desc.GetMediaType()))
		if !validRole || seenRoles[role] {
			return nil, presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
				"structure", roleLabel, mediaType, "",
				"Presentation asset role is missing or duplicated.",
				"select_presentation_asset_again",
			)
		}
		seenRoles[role] = true
		fileName := strings.TrimSpace(desc.GetFileName())
		if fileName == "" || fileName == "." || fileName == ".." || strings.ContainsAny(fileName, "/\\\x00") || len(fileName) > 255 {
			return nil, presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
				"structure", roleLabel, mediaType, "",
				"Presentation asset descriptor has an invalid file name.",
				"select_presentation_asset_again",
			)
		}
		byteLength := desc.GetByteLength()
		if byteLength == 0 {
			return nil, presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID,
				"structure", roleLabel, mediaType, "",
				"Presentation asset descriptor has empty content.",
				"select_presentation_asset_again",
			)
		}
		if byteLength > uint64(limit) {
			return nil, presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_TOO_LARGE,
				"size", roleLabel, mediaType, "",
				"Presentation asset exceeds the Runtime intake size limit.",
				"select_smaller_presentation_asset",
			)
		}
		expectedSHA := desc.GetSha256()
		if !validSHA256Hex(expectedSHA) {
			return nil, presentationValidationError(
				runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH,
				"integrity", roleLabel, mediaType, "",
				"Presentation asset sha256 descriptor is invalid.",
				"select_presentation_asset_again",
			)
		}
		initialCap := min(int(byteLength), presentationAssetStreamChunkBytes)
		accumulators[i] = &presentationStreamAssetAccumulator{
			role:           role,
			roleLabel:      roleLabel,
			fileName:       fileName,
			mediaType:      mediaType,
			expectedSHA:    expectedSHA,
			expectedLength: byteLength,
			buf:            make([]byte, 0, initialCap),
			hasher:         sha256.New(),
		}
	}

	return accumulators, nil
}
