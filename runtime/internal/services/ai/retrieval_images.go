package ai

import (
	"context"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

const (
	maxRetrievalImageBytes = 5_000_000
	maxRetrievalBatchBytes = 14_000_000
)

// @nimi-authority: rule.nimi.runtime.ai-provider.retrieval-image-input
// captureRetrievalImages routes Embed/Rerank image inputs through the sole L1
// mediacustody.Capture pipeline, returning a CapturedSet that directly serves
// as mediacustody.ResolvedMedia without an intermediate ephemeral copy.
func (s *Service) captureRetrievalImages(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	dialectID string,
	ids []string,
) (*mediacustody.CapturedSet, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	captureInputs := make([]mediacustody.CaptureInput, 0, len(ids))
	for _, id := range ids {
		if !localAppBoundedIdentifier(id) || strings.TrimSpace(id) != id {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
		captureInputs = append(captureInputs, mediacustody.CaptureInput{
			Role:       mediacustody.RoleReference,
			MediaKind:  mediacustody.MediaKindImage,
			ArtifactID: id,
			Attributes: map[string]string{"cloud_slot": cloudSlotRetrievalImage},
		})
	}
	opener := &serviceArtifactOpener{
		svc:                 s,
		head:                head,
		includeJobArtifacts: false,
	}
	caller := s.mediaCustodyCaller(ctx, head)
	budget := mediacustody.CustodyBudget{
		MaxTotalBytes:      maxRetrievalBatchBytes,
		MaxItemsPerRole:    map[mediacustody.Role]int{mediacustody.RoleReference: len(ids)},
		MaxBytesPerRole:    map[mediacustody.Role]int64{mediacustody.RoleReference: maxRetrievalBatchBytes},
		AllowedMIMEsByRole: map[mediacustody.Role][]string{mediacustody.RoleReference: {"image/png", "image/jpeg"}},
	}
	set, err := mediacustody.Capture(ctx, mediacustody.CaptureDeps{Opener: opener}, mediacustody.CaptureRequest{
		Caller:  caller,
		Dialect: dialectID,
		Budget:  budget,
		Inputs:  captureInputs,
	})
	if err != nil {
		if !caller.ProtectedLocalApp && opener.firstPartyNotFound {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		return nil, err
	}
	for _, in := range set.Inputs() {
		if in.SizeBytes <= 0 || in.SizeBytes > maxRetrievalImageBytes {
			_ = set.Close()
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		if in.MIMEType != "image/png" && in.MIMEType != "image/jpeg" {
			_ = set.Close()
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
	}
	return set, nil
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
	captured := cloudInputsForSlot(a, cloudSlotRetrievalImage)
	if len(ids) != len(captured) {
		return fmt.Errorf("retrieval image capture count mismatch")
	}
	var total int64
	for i, id := range ids {
		image := captured[i]
		total += image.SizeBytes
		if image.Ordinal != i || image.ArtifactID != id || image.SizeBytes <= 0 || image.SizeBytes > maxRetrievalImageBytes || total > maxRetrievalBatchBytes || (image.MIMEType != "image/png" && image.MIMEType != "image/jpeg") || !isValidHexSHA256(image.SHA256) {
			return fmt.Errorf("invalid retrieval image capture")
		}
	}
	return nil
}
