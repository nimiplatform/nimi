package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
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

func (s *Service) createMediaStagingFile(pattern string) (*os.File, error) {
	root := s.mediaStagingRoot
	if root == "" {
		root = filepath.Join(os.TempDir(), "nimi-runtime-media")
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	return os.CreateTemp(root, pattern)
}

func (s *Service) UploadArtifact(stream runtimev1.RuntimeAiService_UploadArtifactServer) error {
	ctx := stream.Context()
	first, err := stream.Recv()
	if err != nil && !isGRPCEOF(err) {
		return err
	}
	meta := first.GetMetadata()
	mime, err := validateUploadArtifactMetadata(meta)
	if err != nil {
		return err
	}
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: strings.TrimSpace(meta.GetSubjectUserId()), AppID: strings.TrimSpace(meta.GetAppId())}
	if identity := authn.IdentityFromContext(ctx); identity != nil && (owner.SubjectUserID == "" || strings.TrimSpace(identity.SubjectUserID) != owner.SubjectUserID) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if decision, protected := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); protected {
		if decision.AccountID != owner.SubjectUserID || decision.AppID != owner.AppID || decision.RegisteredAppSubject == "" {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		owner.RegisteredAppSubject = decision.RegisteredAppSubject
	}
	stored, err := s.receiveUploadedMedia(ctx, owner, mime, func() (*runtimev1.UploadArtifactChunk, error) {
		frame, err := stream.Recv()
		return frame.GetChunk(), err
	})
	if err != nil {
		return err
	}
	return stream.SendAndClose(&runtimev1.UploadArtifactResponse{Artifact: stored, TraceId: ulid.Make().String()})
}

func (s *Service) receiveUploadedMedia(ctx context.Context, owner *runtimeartifact.ArtifactOwner, mime string, recv func() (*runtimev1.UploadArtifactChunk, error)) (*runtimev1.ScenarioArtifact, error) {
	payload, err := s.createMediaStagingFile("upload-*")
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "Runtime could not stage the media upload"})
	}
	defer func() { _ = payload.Close(); _ = os.Remove(payload.Name()) }()
	digest := sha256.New()
	limit := runtimeartifact.MediaUploadLimit(mime)
	var size int64
	for seq := uint64(0); ; seq++ {
		chunk, err := recv()
		if isGRPCEOF(err) {
			break
		}
		if err != nil {
			return nil, err
		}
		data := chunk.GetBytes()
		if len(data) == 0 || chunk.GetSequence() != seq {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
		}
		size += int64(len(data))
		if len(data) > maxUploadedArtifactChunkBytes || size > limit {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE)
		}
		if _, err := payload.Write(data); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "Runtime could not write the media upload"})
		}
		_, _ = digest.Write(data)
	}
	return s.storeUploadedMediaStream(ctx, owner, mime, size, hex.EncodeToString(digest.Sum(nil)), payload)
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
	case mimeType == "application/pdf", strings.HasPrefix(mimeType, "image/"),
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
