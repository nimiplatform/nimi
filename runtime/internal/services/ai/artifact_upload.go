package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

const (
	maxUploadedArtifactChunkBytes = 4 << 20
)

func (s *Service) UploadArtifact(stream runtimev1.RuntimeAiService_UploadArtifactServer) error {
	var (
		meta        *runtimev1.UploadArtifactMetadata
		owner       *runtimeartifact.ArtifactOwner
		payload     *os.File
		size        int64
		digest      = sha256.New()
		expectedSeq uint64
	)

	for {
		req, err := stream.Recv()
		if err != nil {
			if isGRPCEOF(err) {
				break
			}
			return err
		}
		if req == nil || req.Payload == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
		}
		switch part := req.Payload.(type) {
		case *runtimev1.UploadArtifactRequest_Metadata:
			if meta != nil {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
			}
			meta = part.Metadata
			normalizedMimeType, err := validateUploadArtifactMetadata(meta)
			if err != nil {
				return err
			}
			if identity := authn.IdentityFromContext(stream.Context()); identity != nil {
				if strings.TrimSpace(identity.SubjectUserID) == "" || strings.TrimSpace(identity.SubjectUserID) != strings.TrimSpace(meta.GetSubjectUserId()) {
					return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
				}
			}
			owner = &runtimeartifact.ArtifactOwner{SubjectUserID: strings.TrimSpace(meta.GetSubjectUserId()), AppID: strings.TrimSpace(meta.GetAppId())}
			if decision, protected := accountservice.AuthorizedLocalAppDecisionFromContext(stream.Context()); protected {
				if decision.AccountID != owner.SubjectUserID || decision.AppID != owner.AppID || decision.RegisteredAppSubject == "" {
					return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
				}
				owner.RegisteredAppSubject = decision.RegisteredAppSubject
			}
			meta.MimeType = normalizedMimeType
			payload, err = os.CreateTemp("", "nimi-artifact-upload-*")
			if err != nil {
				return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "Runtime could not stage the media upload"})
			}
			defer func() { _ = payload.Close(); _ = os.Remove(payload.Name()) }()
		case *runtimev1.UploadArtifactRequest_Chunk:
			if meta == nil {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
			}
			chunk := part.Chunk
			if chunk == nil || chunk.GetSequence() != expectedSeq || len(chunk.GetBytes()) == 0 {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
			}
			if len(chunk.GetBytes()) > maxUploadedArtifactChunkBytes {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE)
			}
			size += int64(len(chunk.GetBytes()))
			if size > runtimeartifact.MediaUploadLimit(meta.MimeType) {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE)
			}
			if _, err := payload.Write(chunk.GetBytes()); err != nil {
				return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "Runtime could not write the media upload"})
			}
			_, _ = digest.Write(chunk.GetBytes())
			expectedSeq++
		default:
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
		}
	}

	if meta == nil || size == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}

	stored, err := s.storeUploadedMediaStream(stream.Context(), owner, meta.MimeType, size, hex.EncodeToString(digest.Sum(nil)), payload)
	if err != nil {
		return err
	}
	return stream.SendAndClose(&runtimev1.UploadArtifactResponse{Artifact: stored, TraceId: ulid.Make().String()})
}

func (s *Service) storeUploadedMediaStream(ctx context.Context, owner *runtimeartifact.ArtifactOwner, mime string, size int64, digest string, source io.ReadSeeker) (*runtimev1.ScenarioArtifact, error) {
	if !runtimeartifact.ValidateUploadedStream(mime, source, size) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}
	if s.runtimeArtifacts == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	record := runtimeartifact.ArtifactRecord{Owner: owner, MimeType: mime, SizeBytes: size, ContentSHA256: "sha256:" + strings.TrimPrefix(digest, "sha256:")}
	artifact, err := runtimeartifact.CommitUploadedStream(ctx, s.runtimeArtifacts, record, source)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "uploaded runtime artifact could not be stored"})
	}
	return artifact, nil
}

// storeUploadedArtifact commits bounded inline bytes under the admitted App owner.
func (s *Service) storeUploadedArtifact(
	ctx context.Context,
	appID string,
	subjectUserID string,
	registeredAppSubject string,
	mimeType string,
	payload []byte,
) (*runtimev1.ScenarioArtifact, string, error) {
	if !runtimeartifact.UploadContentMatches(mimeType, payload) {
		return nil, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}
	if s.runtimeArtifacts == nil {
		return nil, "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: subjectUserID, RegisteredAppSubject: registeredAppSubject, AppID: appID}
	artifact, err := runtimeartifact.CommitUpload(ctx, s.runtimeArtifacts, owner, mimeType, payload)
	if err != nil {
		return nil, "", grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "uploaded runtime artifact could not be stored"})
	}
	return artifact, ulid.Make().String(), nil
}

func validateUploadArtifactMetadata(meta *runtimev1.UploadArtifactMetadata) (string, error) {
	if meta == nil {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}
	if strings.TrimSpace(meta.GetAppId()) == "" || strings.TrimSpace(meta.GetSubjectUserId()) == "" {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}
	mimeType := strings.ToLower(strings.TrimSpace(meta.GetMimeType()))
	switch {
	case strings.HasPrefix(mimeType, "image/"),
		strings.HasPrefix(mimeType, "audio/"),
		strings.HasPrefix(mimeType, "video/"):
		return mimeType, nil
	default:
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}
}

func isGRPCEOF(err error) bool {
	return errors.Is(err, io.EOF)
}
