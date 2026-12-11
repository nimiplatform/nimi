package ai

import (
	"context"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.r109
// UploadLocalAppArtifact imports bounded inline bytes or an asset from the authenticated
// App's store. A source artifact reference is reserved for canonical WAV preparation.
func (s *Service) UploadLocalAppArtifact(ctx context.Context, req *runtimev1.UploadLocalAppArtifactRequest) (*runtimev1.UploadLocalAppArtifactResponse, error) {
	decision, err := localAppScenarioDecision(ctx, accountservice.LocalAppOperationArtifactUpload, localappop.AppOperationIDArtifactUpload)
	if err != nil {
		return nil, err
	}
	if req != nil && (req.GetAudioPreparation() != nil || req.GetSourceArtifactId() != "") {
		return s.prepareLocalAppAudioArtifact(ctx, decision, req)
	}
	if path := req.GetAppAssetRelativePath(); path != "" {
		mime := req.GetMimeType()
		switch mime {
		case "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "audio/wav", "audio/mpeg", "audio/flac", "video/mp4":
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED)
		}
		if _, err := appstorage.NormalizeAssetRelativePath(path); err != nil || len(req.GetBytes()) != 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
		}
		if s.localAppAssetSource == nil {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
		}
		opened, err := s.localAppAssetSource(ctx, appstorage.ManagedOwner{AccountID: decision.AccountID, RegisteredAppSubject: decision.RegisteredAppSubject}, path)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
		}
		defer func() { _ = opened.Body.Close() }()
		if opened.Record.SizeBytes > runtimeartifact.MediaUploadLimit(mime) {
			return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE)
		}
		owner := &runtimeartifact.ArtifactOwner{SubjectUserID: decision.AccountID, AppID: decision.AppID, RegisteredAppSubject: decision.RegisteredAppSubject}
		stored, err := s.storeUploadedMediaStream(ctx, owner, mime, opened.Record.SizeBytes, opened.Record.SHA256, opened.Body)
		if err != nil {
			return nil, err
		}
		return &runtimev1.UploadLocalAppArtifactResponse{ArtifactId: stored.GetArtifactId(), SizeBytes: stored.GetSizeBytes(), MimeType: mime}, nil
	}
	if req.GetMimeType() == "text/vnd.abc" {
		return s.uploadLocalAppMusicScore(ctx, decision, req)
	}
	if req == nil || len(req.GetBytes()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_INVALID)
	}
	if len(req.GetBytes()) > runtimeartifact.MaxInlineBytes {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_ARTIFACT_UPLOAD_TOO_LARGE)
	}
	mimeType := strings.ToLower(strings.TrimSpace(req.GetMimeType()))
	switch mimeType {
	case "application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "audio/wav", "audio/mpeg", "video/mp4":
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED)
	}
	stored, _, err := s.storeUploadedArtifact(ctx, decision.AppID, decision.AccountID, decision.RegisteredAppSubject, mimeType, req.GetBytes())
	if err != nil {
		return nil, err
	}
	return &runtimev1.UploadLocalAppArtifactResponse{
		ArtifactId: stored.GetArtifactId(),
		SizeBytes:  stored.GetSizeBytes(),
		MimeType:   stored.GetMimeType(),
	}, nil
}

func (s *Service) UploadLocalAppArtifactStream(stream runtimev1.RuntimeAiService_UploadLocalAppArtifactStreamServer) error {
	ctx := stream.Context()
	decision, err := localAppScenarioDecision(ctx, localappop.OperationArtifactUploadStream, localappop.AppOperationIDArtifactUploadStream)
	if err != nil {
		return err
	}
	first, err := stream.Recv()
	if err != nil && !isGRPCEOF(err) {
		return err
	}
	mime := strings.ToLower(strings.TrimSpace(first.GetMetadata().GetMimeType()))
	switch mime {
	case "application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "audio/wav", "audio/mpeg", "audio/flac", "video/mp4":
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED)
	}
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: decision.AccountID, AppID: decision.AppID, RegisteredAppSubject: decision.RegisteredAppSubject}
	stored, err := s.receiveUploadedMedia(ctx, owner, mime, func() (*runtimev1.UploadArtifactChunk, error) {
		frame, err := stream.Recv()
		return frame.GetChunk(), err
	})
	if err != nil {
		return err
	}
	return stream.SendAndClose(&runtimev1.UploadLocalAppArtifactStreamResponse{ArtifactId: stored.GetArtifactId(), SizeBytes: stored.GetSizeBytes(), MimeType: stored.GetMimeType()})
}
