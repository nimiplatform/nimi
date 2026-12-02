package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

const (
	maxRetrievalImageBytes = 5_000_000
	maxRetrievalBatchBytes = 14_000_000
)

// @nimi-authority: rule.nimi.runtime.ai-provider.retrieval-image-input
func (s *Service) captureRetrievalImages(ctx context.Context, head *runtimev1.ScenarioRequestHead, ids []string) ([]nimillm.CapturedMediaReference, error) {
	var images []nimillm.CapturedMediaReference
	remaining := int64(maxRetrievalBatchBytes)
	for _, id := range ids {
		if !localAppBoundedIdentifier(id) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
		data, mime, err := s.resolveOwnedMediaArtifactBytes(ctx, head, id, "image/", min(remaining, maxRetrievalImageBytes))
		if err != nil {
			return nil, err
		}
		if mime != "image/png" && mime != "image/jpeg" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		digest := sha256.Sum256(data)
		image := nimillm.CapturedMediaReference{ArtifactID: id, MIMEType: mime, SHA256: hex.EncodeToString(digest[:]), Bytes: data}
		if err := nimillm.ValidateImageReference(&image, id); err != nil {
			return nil, err
		}
		images = append(images, image)
		remaining -= int64(len(data))
	}
	return images, nil
}

func validateCapturedRetrievalImages(a *cloudResolvedAssembly) error {
	if a == nil {
		return fmt.Errorf("missing cloud execution capture")
	}
	var ids []string
	switch a.RequestKind {
	case cloudResolvedRequestEmbed:
		var spec runtimev1.TextEmbedScenarioSpec
		if err := protojson.Unmarshal(a.Request, &spec); err != nil {
			return err
		}
		ids = spec.ImageArtifactIds
	case cloudResolvedRequestRerank:
		var spec runtimev1.TextRerankScenarioSpec
		if err := protojson.Unmarshal(a.Request, &spec); err != nil {
			return err
		}
		ids = spec.ImageArtifactIds
	}
	if len(ids) != len(a.RetrievalImages) {
		return fmt.Errorf("retrieval image capture count mismatch")
	}
	var total int
	for i, id := range ids {
		image := &a.RetrievalImages[i]
		total += len(image.Bytes)
		if len(image.Bytes) > maxRetrievalImageBytes || total > maxRetrievalBatchBytes || (image.MIMEType != "image/png" && image.MIMEType != "image/jpeg") {
			return fmt.Errorf("invalid retrieval image capture")
		}
		if err := nimillm.ValidateImageReference(image, id); err != nil {
			return err
		}
	}
	return nil
}
