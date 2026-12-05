package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
)

type stagedCloudInputBody struct {
	jobBodyID string
	mimeType  string
	sha256Hex string
	data      []byte
}

// detachCloudMediaInputBodies moves captured raw media bytes off the durable
// cloudResolvedAssembly into Job-owned private JobBodyStore staging items,
// leaving only lightweight metadata ({ArtifactID, JobBodyID, MIMEType, SHA256,
// SizeBytes}) on the assembly before persistence to scenario-jobs.json.
func detachCloudMediaInputBodies(jobID string, assembly *cloudResolvedAssembly) ([]stagedCloudInputBody, []runtimeartifact.JobBodySlot) {
	if assembly == nil || strings.TrimSpace(jobID) == "" {
		return nil, nil
	}
	var staged []stagedCloudInputBody
	var slots []runtimeartifact.JobBodySlot
	detachRef := func(ref *nimillm.CapturedMediaReference) {
		if ref == nil || len(ref.Bytes) == 0 {
			return
		}
		data := ref.Bytes
		digestHex := ref.SHA256
		if digestHex == "" {
			sum := sha256.Sum256(data)
			digestHex = hex.EncodeToString(sum[:])
		}
		bodyID := fmt.Sprintf("%s-input-%d", jobID, len(staged)+1)
		staged = append(staged, stagedCloudInputBody{
			jobBodyID: bodyID,
			mimeType:  ref.MIMEType,
			sha256Hex: digestHex,
			data:      data,
		})
		slots = append(slots, runtimeartifact.JobBodySlot{
			ArtifactID: bodyID,
			MaxBytes:   int64(len(data)),
		})
		ref.JobBodyID = bodyID
		ref.SHA256 = digestHex
		ref.SizeBytes = int64(len(data))
		ref.Bytes = nil
	}
	detachRef(assembly.ImageReference)
	for i := range assembly.OrderedImageReferences {
		detachRef(&assembly.OrderedImageReferences[i])
	}
	detachRef(assembly.ImageMaskReference)
	detachRef(assembly.ImageMarkupReference)
	for i := range assembly.VideoMediaReferences {
		detachRef(&assembly.VideoMediaReferences[i].Reference)
	}
	if ref := assembly.MusicReference; ref != nil && len(ref.Bytes) > 0 {
		data := ref.Bytes
		digestHex := ref.SHA256
		if digestHex == "" {
			sum := sha256.Sum256(data)
			digestHex = hex.EncodeToString(sum[:])
		}
		bodyID := fmt.Sprintf("%s-input-%d", jobID, len(staged)+1)
		staged = append(staged, stagedCloudInputBody{
			jobBodyID: bodyID,
			mimeType:  ref.MIMEType,
			sha256Hex: digestHex,
			data:      data,
		})
		slots = append(slots, runtimeartifact.JobBodySlot{
			ArtifactID: bodyID,
			MaxBytes:   int64(len(data)),
		})
		ref.JobBodyID = bodyID
		ref.SHA256 = digestHex
		ref.SizeBytes = int64(len(data))
		ref.Bytes = nil
	}
	if ref := assembly.MusicVideoReference; ref != nil && len(ref.Bytes) > 0 {
		data := ref.Bytes
		digestHex := ref.SHA256
		if digestHex == "" {
			sum := sha256.Sum256(data)
			digestHex = hex.EncodeToString(sum[:])
		}
		bodyID := fmt.Sprintf("%s-input-%d", jobID, len(staged)+1)
		staged = append(staged, stagedCloudInputBody{
			jobBodyID: bodyID,
			mimeType:  ref.MIMEType,
			sha256Hex: digestHex,
			data:      data,
		})
		slots = append(slots, runtimeartifact.JobBodySlot{
			ArtifactID: bodyID,
			MaxBytes:   int64(len(data)),
		})
		ref.JobBodyID = bodyID
		ref.SHA256 = digestHex
		ref.SizeBytes = int64(len(data))
		ref.Bytes = nil
	}
	return staged, slots
}

func (s *Service) stageCloudMediaInputBodies(ctx context.Context, jobID string, owner *runtimeartifact.ArtifactOwner, items []stagedCloudInputBody) error {
	if len(items) == 0 {
		return nil
	}
	store, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
	if !ok {
		return grpcerr.WithReasonCodeOptions(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{
			Message: "Runtime input body custody store is unavailable",
		})
	}
	for _, item := range items {
		record := runtimeartifact.ArtifactRecord{
			ProducerJobID: jobID,
			Owner:         owner,
			MimeType:      item.mimeType,
			SizeBytes:     int64(len(item.data)),
			ContentSHA256: "sha256:" + item.sha256Hex,
		}
		if err := store.StageJobBody(ctx, item.jobBodyID, record, io.NopCloser(bytes.NewReader(item.data))); err != nil {
			if errors.Is(err, runtimeartifact.ErrJobBodyCapacity) {
				return jobCapacityError(err)
			}
			return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{
				Message: "Runtime input body custody staging failed",
			})
		}
	}
	return nil
}

func runtimeArtifactOwnerForSubmission(ctx context.Context, head *runtimev1.ScenarioRequestHead) *runtimeartifact.ArtifactOwner {
	if owner := localAppJobOwnerFromContext(ctx); owner.valid() {
		return &runtimeartifact.ArtifactOwner{
			SubjectUserID:        owner.AccountID,
			RegisteredAppSubject: owner.RegisteredAppSubject,
			AppID:                owner.ProducerAppID,
		}
	}
	return runtimeArtifactOwner(head)
}

func collectCloudAssemblyInputBodyIDs(assembly *cloudResolvedAssembly) ([]string, error) {
	if assembly == nil {
		return nil, nil
	}
	var ids []string
	seen := map[string]bool{}
	add := func(id string) error {
		if id == "" {
			return nil
		}
		if id != strings.TrimSpace(id) || len(id) > 160 || seen[id] {
			return fmt.Errorf("Job input body slot identity is invalid")
		}
		seen[id] = true
		ids = append(ids, id)
		return nil
	}
	if assembly.ImageReference != nil {
		if err := add(assembly.ImageReference.JobBodyID); err != nil {
			return nil, err
		}
	}
	for i := range assembly.OrderedImageReferences {
		if err := add(assembly.OrderedImageReferences[i].JobBodyID); err != nil {
			return nil, err
		}
	}
	if assembly.ImageMaskReference != nil {
		if err := add(assembly.ImageMaskReference.JobBodyID); err != nil {
			return nil, err
		}
	}
	if assembly.ImageMarkupReference != nil {
		if err := add(assembly.ImageMarkupReference.JobBodyID); err != nil {
			return nil, err
		}
	}
	for i := range assembly.VideoMediaReferences {
		if err := add(assembly.VideoMediaReferences[i].Reference.JobBodyID); err != nil {
			return nil, err
		}
	}
	if assembly.MusicReference != nil {
		if err := add(assembly.MusicReference.JobBodyID); err != nil {
			return nil, err
		}
	}
	if assembly.MusicVideoReference != nil {
		if err := add(assembly.MusicVideoReference.JobBodyID); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

func validateScenarioJobInputBodyBindings(record *scenarioJobRecord) error {
	if record == nil {
		return nil
	}
	if err := validateScenarioInputBodyIDs(record.inputBodyArtifactIDs); err != nil {
		return err
	}
	if len(record.inputBodyArtifactIDs) > 0 && record.job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
		return fmt.Errorf("Job input bodies require an ASYNC_JOB owner")
	}
	outputSet := make(map[string]bool, len(record.bodyArtifactIDs))
	for _, id := range record.bodyArtifactIDs {
		outputSet[id] = true
	}
	inputSet := make(map[string]bool, len(record.inputBodyArtifactIDs))
	for _, id := range record.inputBodyArtifactIDs {
		if outputSet[id] {
			return fmt.Errorf("Job input body overlaps output body slot")
		}
		inputSet[id] = true
	}
	referenced, err := collectCloudAssemblyInputBodyIDs(record.cloudAssembly)
	if err != nil {
		return err
	}
	if record.cloudAssembly == nil {
		if len(record.inputBodyArtifactIDs) > 0 {
			return fmt.Errorf("Job input bodies require a Cloud ResolvedAssembly")
		}
		return nil
	}
	referencedSet := make(map[string]bool, len(referenced))
	for _, id := range referenced {
		referencedSet[id] = true
	}
	if !isTerminalScenarioJobStatus(record.job.GetStatus()) {
		if len(referencedSet) != len(inputSet) {
			return fmt.Errorf("nonterminal Job input body custody set disagrees with captured references")
		}
		for id := range referencedSet {
			if !inputSet[id] {
				return fmt.Errorf("nonterminal Job input body custody is missing a captured reference")
			}
		}
		return nil
	}
	for id := range inputSet {
		if !referencedSet[id] {
			return fmt.Errorf("terminal Job input body cleanup set contains an unreferenced slot")
		}
	}
	return nil
}

func (s *Service) openVerifiedCloudInputBody(
	ctx context.Context,
	jobID string,
	jobBodyID string,
	expectedMIME string,
	expectedSHA256 string,
	expectedSizeBytes int64,
) ([]byte, error) {
	invalid := func(message string) error {
		return grpcerr.WithReasonCodeOptions(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{
			Message: message,
		})
	}
	store, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
	if !ok || strings.TrimSpace(jobID) == "" || strings.TrimSpace(jobBodyID) == "" ||
		expectedSizeBytes <= 0 || expectedSizeBytes > runtimeartifact.MaxCustodyBytes || !nimillm.IsLowerHexSHA256(expectedSHA256) {
		return nil, invalid("captured media input body custody metadata is invalid")
	}
	source, ok := store.OpenJobBody(ctx, jobID, jobBodyID)
	if !ok || source == nil || source.Body == nil {
		return nil, invalid("captured media input body is unavailable or corrupted")
	}
	defer func() { _ = source.Body.Close() }()
	if source.Record.SizeBytes != expectedSizeBytes || (expectedMIME != "" && source.Record.MimeType != expectedMIME) {
		return nil, invalid("captured media input body metadata mismatch")
	}
	data, err := io.ReadAll(io.LimitReader(source.Body, expectedSizeBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, invalid("captured media input body read failed")
	}
	if int64(len(data)) != expectedSizeBytes {
		return nil, invalid("captured media input body size mismatch")
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != expectedSHA256 {
		return nil, invalid("captured media input body SHA-256 verification failed")
	}
	return data, nil
}

func (s *Service) materializeCloudMediaInputReferences(ctx context.Context, effective *cloudMediaEffectiveInputs) (context.Context, error) {
	if effective == nil || effective.resolvedAssembly == nil {
		return ctx, nil
	}
	assembly := effective.resolvedAssembly
	var resolvedJobID string
	needJobID := func() (string, error) {
		if resolvedJobID != "" {
			return resolvedJobID, nil
		}
		jobID, err := connector.JobIDForCredentialCustodyRef(effective.connector.CredentialCustodyRef)
		if err != nil {
			return "", grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{
				Message: "captured media input body owner could not be resolved",
			})
		}
		resolvedJobID = jobID
		return resolvedJobID, nil
	}
	materializeRef := func(ref *nimillm.CapturedMediaReference) (*nimillm.CapturedMediaReference, error) {
		if ref == nil {
			return nil, nil
		}
		if !ref.HasJobBody() {
			return ref, nil
		}
		jobID, err := needJobID()
		if err != nil {
			return nil, err
		}
		data, err := s.openVerifiedCloudInputBody(ctx, jobID, ref.JobBodyID, ref.MIMEType, ref.SHA256, ref.SizeBytes)
		if err != nil {
			return nil, err
		}
		return &nimillm.CapturedMediaReference{
			ArtifactID: ref.ArtifactID,
			MIMEType:   ref.MIMEType,
			SHA256:     ref.SHA256,
			SizeBytes:  ref.SizeBytes,
			Bytes:      data,
		}, nil
	}
	if ref := assembly.MusicReference; ref != nil {
		materialized := ref
		if ref.HasJobBody() {
			jobID, err := needJobID()
			if err != nil {
				return ctx, err
			}
			data, err := s.openVerifiedCloudInputBody(ctx, jobID, ref.JobBodyID, ref.MIMEType, ref.SHA256, ref.SizeBytes)
			if err != nil {
				return ctx, err
			}
			materialized = &nimillm.MusicReferenceAudio{
				ArtifactID:      ref.ArtifactID,
				MIMEType:        ref.MIMEType,
				SHA256:          ref.SHA256,
				SizeBytes:       ref.SizeBytes,
				Bytes:           data,
				DurationSeconds: ref.DurationSeconds,
			}
		}
		ctx = nimillm.WithMusicReferenceAudio(ctx, materialized)
	}
	if ref := assembly.MusicVideoReference; ref != nil {
		materialized := ref
		if ref.HasJobBody() {
			jobID, err := needJobID()
			if err != nil {
				return ctx, err
			}
			data, err := s.openVerifiedCloudInputBody(ctx, jobID, ref.JobBodyID, ref.MIMEType, ref.SHA256, ref.SizeBytes)
			if err != nil {
				return ctx, err
			}
			materialized = &nimillm.MusicReferenceVideo{
				ArtifactID: ref.ArtifactID,
				MIMEType:   ref.MIMEType,
				SHA256:     ref.SHA256,
				SizeBytes:  ref.SizeBytes,
				Bytes:      data,
			}
		}
		ctx = nimillm.WithMusicReferenceVideo(ctx, materialized)
	}
	if ref, err := materializeRef(assembly.ImageReference); err != nil {
		return ctx, err
	} else if ref != nil {
		ctx = nimillm.WithImageReference(ctx, ref)
	}
	if len(assembly.OrderedImageReferences) > 0 {
		materialized := make([]nimillm.CapturedMediaReference, len(assembly.OrderedImageReferences))
		for i := range assembly.OrderedImageReferences {
			ref, err := materializeRef(&assembly.OrderedImageReferences[i])
			if err != nil {
				return ctx, err
			}
			materialized[i] = *ref
		}
		ctx = nimillm.WithOrderedImageReferences(ctx, materialized)
	}
	if ref, err := materializeRef(assembly.ImageMaskReference); err != nil {
		return ctx, err
	} else if ref != nil {
		ctx = nimillm.WithImageMaskReference(ctx, ref)
	}
	if ref, err := materializeRef(assembly.ImageMarkupReference); err != nil {
		return ctx, err
	} else if ref != nil {
		ctx = nimillm.WithImageMarkupReference(ctx, ref)
	}
	if len(assembly.VideoMediaReferences) > 0 {
		materialized := make([]nimillm.CloudVideoMediaReference, len(assembly.VideoMediaReferences))
		for i := range assembly.VideoMediaReferences {
			ref, err := materializeRef(&assembly.VideoMediaReferences[i].Reference)
			if err != nil {
				return ctx, err
			}
			materialized[i] = nimillm.CloudVideoMediaReference{
				ContentIndex: assembly.VideoMediaReferences[i].ContentIndex,
				Reference:    *ref,
			}
		}
		ctx = nimillm.WithCloudVideoMediaReferences(ctx, materialized)
	}
	return ctx, nil
}
