package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

type textMediaPartKey struct {
	msgIndex  int
	partIndex int
}

type textGenerateResolution struct {
	spec              *runtimev1.TextGenerateScenarioSpec
	media             *mediacustody.CapturedSet
	partMediaOrdinals map[textMediaPartKey]int
	cleanup           func()
}

func (r textGenerateResolution) release() {
	if r.media != nil {
		_ = r.media.Close()
	}
	if r.cleanup != nil {
		r.cleanup()
	}
}

func isInlinePDFDataURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(strings.ToLower(trimmed), "data:") {
		return false
	}
	rest := trimmed[len("data:"):]
	if comma := strings.IndexByte(rest, ','); comma >= 0 {
		rest = rest[:comma]
	}
	mediaType := rest
	if semi := strings.IndexByte(rest, ';'); semi >= 0 {
		mediaType = rest[:semi]
	}
	return strings.EqualFold(strings.TrimSpace(mediaType), "application/pdf")
}

func textPartRawURL(part *runtimev1.ChatContentPart) (string, mediacustody.MediaKind, bool) {
	if part == nil {
		return "", "", false
	}
	switch part.GetType() {
	case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL:
		return part.GetImageUrl().GetUrl(), mediacustody.MediaKindImage, true
	case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL:
		return part.GetAudioUrl(), mediacustody.MediaKindAudio, true
	case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
		return part.GetVideoUrl(), mediacustody.MediaKindVideo, true
	default:
		return "", "", false
	}
}

func (s *Service) resolveSelectedLocalTextGenerateScenario(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextGenerateScenarioSpec,
) (textGenerateResolution, error) {
	if spec == nil {
		return textGenerateResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	cloned, ok := proto.Clone(spec).(*runtimev1.TextGenerateScenarioSpec)
	if !ok || cloned == nil {
		return textGenerateResolution{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	normalizeClonedReasoningConfig(cloned)

	for _, message := range cloned.GetInput() {
		if message == nil || len(message.GetParts()) == 0 {
			continue
		}
		resolvedParts := make([]*runtimev1.ChatContentPart, 0, len(message.GetParts()))
		for _, part := range message.GetParts() {
			if part == nil {
				continue
			}
			if rawURL, _, hasURL := textPartRawURL(part); hasURL {
				if isInlinePDFDataURL(rawURL) {
					return textGenerateResolution{}, localAppTextInputInvalid()
				}
			}
			if strings.EqualFold(strings.TrimSpace(part.GetArtifactRef().GetMimeType()), "application/pdf") && message.GetRole() != "user" {
				return textGenerateResolution{}, localAppTextInputInvalid()
			}
			if part.GetType() != runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF {
				resolvedParts = append(resolvedParts, part)
				continue
			}
			resolvedPart, err := s.resolveTextGenerateArtifactPart(ctx, head, part.GetArtifactRef())
			if err != nil {
				return textGenerateResolution{}, err
			}
			resolvedParts = append(resolvedParts, resolvedPart)
		}
		message.Parts = resolvedParts
	}

	if err := validateResolvedTextGenerateInput(cloned.GetSystemPrompt(), cloned.GetInput()); err != nil {
		return textGenerateResolution{}, err
	}

	return textGenerateResolution{
		spec: cloned,
	}, nil
}

// resolveCloudTextGenerateScenario resolves Cloud text multimodal inputs directly
// through L1 mediacustody.Capture + OwnedMediaInputBudget without writing
// intermediate temp files or bouncing artifact bytes through base64 data: URIs.
func (s *Service) resolveCloudTextGenerateScenario(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextGenerateScenarioSpec,
	dialect nimillm.BaseDialect,
	quirks *nimillm.DialectQuirks,
) (textGenerateResolution, error) {
	if spec == nil {
		return textGenerateResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	cloned, ok := proto.Clone(spec).(*runtimev1.TextGenerateScenarioSpec)
	if !ok || cloned == nil {
		return textGenerateResolution{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	normalizeClonedReasoningConfig(cloned)

	var captureInputs []mediacustody.CaptureInput
	partOrdinals := make(map[textMediaPartKey]int)
	roleByCaptureIndex := make(map[int]string)
	expectedMIMEByArtifact := make(map[string]string)
	_, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)

	for msgIdx, message := range cloned.GetInput() {
		if message == nil || len(message.GetParts()) == 0 {
			continue
		}
		for partIdx, part := range message.GetParts() {
			if part == nil {
				continue
			}
			switch part.GetType() {
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT:
				continue
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
				runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL,
				runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
				rawURL, mediaKind, _ := textPartRawURL(part)
				if isInlinePDFDataURL(rawURL) {
					return textGenerateResolution{}, localAppTextInputInvalid()
				}
				if rawURL == "" {
					continue
				}
				idx := len(captureInputs)
				partOrdinals[textMediaPartKey{msgIndex: msgIdx, partIndex: partIdx}] = idx
				roleByCaptureIndex[idx] = message.GetRole()
				captureInputs = append(captureInputs, mediacustody.CaptureInput{
					Role:      mediacustody.RoleSource,
					MediaKind: mediaKind,
					RemoteURL: rawURL,
				})
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF:
				ref := part.GetArtifactRef()
				if ref == nil {
					return textGenerateResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				rawArtID := ref.GetArtifactId()
				artID := strings.TrimSpace(rawArtID)
				if artID == "" || artID != rawArtID {
					return textGenerateResolution{}, localAppTextInputInvalid()
				}
				declaredMIME := strings.TrimSpace(ref.GetMimeType())
				if strings.EqualFold(declaredMIME, "application/pdf") && (message.GetRole() != "user" || !localApp) {
					return textGenerateResolution{}, localAppTextInputInvalid()
				}
				var kind mediacustody.MediaKind
				if declaredMIME != "" {
					kind = mediaKindFromTextPartMIME(declaredMIME, "")
					if prev, exists := expectedMIMEByArtifact[artID]; exists && !strings.EqualFold(prev, declaredMIME) {
						return textGenerateResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					expectedMIMEByArtifact[artID] = declaredMIME
				}
				idx := len(captureInputs)
				partOrdinals[textMediaPartKey{msgIndex: msgIdx, partIndex: partIdx}] = idx
				roleByCaptureIndex[idx] = message.GetRole()
				captureInputs = append(captureInputs, mediacustody.CaptureInput{
					Role:       mediacustody.RoleSource,
					MediaKind:  kind,
					ArtifactID: artID,
				})
			default:
				return textGenerateResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
		}
	}

	if err := validateResolvedTextGenerateInput(cloned.GetSystemPrompt(), cloned.GetInput()); err != nil {
		return textGenerateResolution{}, err
	}

	if len(captureInputs) == 0 {
		return textGenerateResolution{spec: cloned}, nil
	}

	budget := dialect.CustodyBudget(quirks)
	if textSpecContainsPDF(cloned) && s.cloudPDFDocumentLimit > 0 {
		if budget.MaxTotalBytes <= 0 || s.cloudPDFDocumentLimit < budget.MaxTotalBytes {
			budget.MaxTotalBytes = s.cloudPDFDocumentLimit
		}
		if budget.MaxBytesPerRole != nil {
			if cur := budget.MaxBytesPerRole[mediacustody.RoleSource]; cur <= 0 || s.cloudPDFDocumentLimit < cur {
				budget.MaxBytesPerRole[mediacustody.RoleSource] = s.cloudPDFDocumentLimit
			}
		}
	}

	opener := &cloudTextBudgetArtifactOpener{
		inner: &serviceArtifactOpener{
			svc:                 s,
			head:                head,
			includeJobArtifacts: true,
		},
		expectedMIME: expectedMIMEByArtifact,
		localApp:     localApp,
	}
	capturedSet, err := mediacustody.Capture(ctx, mediacustody.CaptureDeps{Opener: opener}, mediacustody.CaptureRequest{
		Caller:  s.mediaCustodyCaller(ctx, head),
		Dialect: dialect.ID(),
		Budget:  budget,
		Inputs:  captureInputs,
	})
	if err != nil {
		if opener.budgetErr != nil {
			return textGenerateResolution{}, opener.budgetErr
		}
		return textGenerateResolution{}, err
	}

	// Enforce PDF policy on mediacustody.Capture's sniffed MIME so an omitted or
	// disguised mime_type cannot bypass role=="user", LocalApp authorization, or
	// cloudPDFDocumentLimit.
	var totalPDFBytes int64
	for idx, in := range capturedSet.Inputs() {
		if !strings.EqualFold(strings.TrimSpace(in.MIMEType), "application/pdf") {
			continue
		}
		if !localApp || roleByCaptureIndex[idx] != "user" {
			_ = capturedSet.Close()
			return textGenerateResolution{}, localAppTextInputInvalid()
		}
		totalPDFBytes += in.SizeBytes
	}
	if totalPDFBytes > 0 && s.cloudPDFDocumentLimit > 0 && totalPDFBytes > s.cloudPDFDocumentLimit {
		_ = capturedSet.Close()
		return textGenerateResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	return textGenerateResolution{
		spec:              cloned,
		media:             capturedSet,
		partMediaOrdinals: partOrdinals,
	}, nil
}

type cloudTextBudgetArtifactOpener struct {
	inner        *serviceArtifactOpener
	expectedMIME map[string]string
	localApp     bool
	budgetErr    error
}

func (o *cloudTextBudgetArtifactOpener) OpenArtifact(
	ctx context.Context,
	artifactID string,
	check func(mediacustody.ArtifactMeta) error,
) (*mediacustody.OpenedArtifact, error) {
	if o == nil || o.inner == nil || o.inner.svc == nil {
		return nil, mediacustody.ErrArtifactNotFound
	}
	expected := strings.TrimSpace(o.expectedMIME[artifactID])
	// Run declared-MIME comparison, PDF policy, and OwnedMediaInputBudget
	// reservation strictly INSIDE the post-authorization check callback so
	// unauthorized callers never get a cross-account MIME oracle and ScenarioJob
	// artifacts are uniformly charged to OwnedMediaInputBudget.
	wrappedCheck := func(meta mediacustody.ArtifactMeta) error {
		if check != nil {
			if err := check(meta); err != nil {
				return err
			}
		}
		actualMIME := strings.TrimSpace(meta.MIMEType)
		if expected != "" && !strings.EqualFold(expected, actualMIME) {
			err := grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			o.budgetErr = err
			return err
		}
		if strings.EqualFold(actualMIME, "application/pdf") {
			if !o.localApp {
				err := localAppTextInputInvalid()
				o.budgetErr = err
				return err
			}
			if o.inner.svc.cloudPDFDocumentLimit > 0 && meta.SizeBytes > o.inner.svc.cloudPDFDocumentLimit {
				err := grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				o.budgetErr = err
				return err
			}
		}
		if meta.SizeBytes > 0 {
			if err := textbehavior.ReserveOwnedMediaInput(ctx, meta.SizeBytes); err != nil {
				o.budgetErr = err
				return err
			}
		}
		return nil
	}
	return o.inner.OpenArtifact(ctx, artifactID, wrappedCheck)
}

func validateResolvedTextGenerateInput(systemPrompt string, input []*runtimev1.ChatMessage) error {
	if strings.TrimSpace(systemPrompt) != "" {
		return nil
	}
	for _, message := range input {
		if chatMessageHasRenderableContent(message) {
			return nil
		}
	}
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
}

func chatMessageHasRenderableContent(message *runtimev1.ChatMessage) bool {
	if message == nil {
		return false
	}
	if strings.TrimSpace(message.GetContent()) != "" {
		return true
	}
	for _, item := range message.GetTurnItems() {
		if item.GetToolResult() != nil || item.GetOutput().GetToolCall() != nil || strings.TrimSpace(item.GetOutput().GetText().GetText()) != "" {
			return true
		}
	}
	for _, part := range message.GetParts() {
		if part == nil {
			continue
		}
		switch part.GetType() {
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT:
			if strings.TrimSpace(part.GetText()) != "" {
				return true
			}
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL:
			if strings.TrimSpace(part.GetImageUrl().GetUrl()) != "" {
				return true
			}
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
			if strings.TrimSpace(part.GetVideoUrl()) != "" {
				return true
			}
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL:
			if strings.TrimSpace(part.GetAudioUrl()) != "" {
				return true
			}
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF:
			if strings.TrimSpace(part.GetArtifactRef().GetArtifactId()) != "" {
				return true
			}
		}
	}
	return false
}

type resolvedTextGenerateArtifact struct {
	location string
	payload  []byte
	mimeType string
}

func (s *Service) resolveTextGenerateArtifactPart(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	ref *runtimev1.ChatContentArtifactRef,
) (*runtimev1.ChatContentPart, error) {
	if ref == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if strings.EqualFold(strings.TrimSpace(ref.GetMimeType()), "application/pdf") {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	}

	resolved, err := s.resolveTextGenerateArtifact(ctx, head, ref)
	if err != nil {
		return nil, err
	}
	if strings.EqualFold(strings.TrimSpace(resolved.mimeType), "application/pdf") {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	}
	partType, err := classifyTextGenerateArtifactMedia(ref.GetMimeType(), resolved.mimeType, resolved.location)
	if err != nil {
		return nil, err
	}

	switch partType {
	case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL:
		var imageURL string
		if len(resolved.payload) > 0 {
			imageURL, err = inlineTextGenerateImageBytes(resolved.payload, resolved.mimeType)
		} else {
			imageURL, err = inlineTextGenerateImageURL(resolved.location, resolved.mimeType)
		}
		if err != nil {
			return nil, err
		}
		return &runtimev1.ChatContentPart{
			Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
			Content: &runtimev1.ChatContentPart_ImageUrl{
				ImageUrl: &runtimev1.ChatContentImageURL{
					// ArtifactRef carries no detail choice. Preserve omission;
					// the captured adapter owns the native model's default.
					Url: imageURL,
				},
			},
		}, nil
	case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
		var inline string
		if len(resolved.payload) > 0 {
			inline, err = inlineOwnedTextMediaBytes(resolved.payload, resolved.mimeType)
		} else {
			inline, err = inlineOwnedTextMediaURL(resolved.location, resolved.mimeType)
		}
		if err != nil {
			return nil, err
		}
		return &runtimev1.ChatContentPart{Type: partType, Content: &runtimev1.ChatContentPart_VideoUrl{VideoUrl: inline}}, nil
	case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL:
		var inline string
		if len(resolved.payload) > 0 {
			inline, err = inlineOwnedTextMediaBytes(resolved.payload, resolved.mimeType)
		} else {
			inline, err = inlineOwnedTextMediaURL(resolved.location, resolved.mimeType)
		}
		if err != nil {
			return nil, err
		}
		return &runtimev1.ChatContentPart{Type: partType, Content: &runtimev1.ChatContentPart_AudioUrl{AudioUrl: inline}}, nil
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
}

func (s *Service) resolveTextGenerateArtifact(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	ref *runtimev1.ChatContentArtifactRef,
) (resolvedTextGenerateArtifact, error) {
	if ref == nil {
		return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	if artifactID := strings.TrimSpace(ref.GetArtifactId()); artifactID != "" {
		if decision, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
			if err := s.reserveOwnedTextArtifact(ctx, decision, artifactID, ref.GetMimeType()); err != nil {
				return resolvedTextGenerateArtifact{}, err
			}
			source, err := s.openAuthorizedLocalAppArtifact(ctx, decision, artifactID, localAppArtifactOperationInput)
			if err != nil {
				return resolvedTextGenerateArtifact{}, err
			}
			defer func() { _ = source.Body.Close() }()
			if expected := strings.TrimSpace(ref.GetMimeType()); expected != "" && expected != source.Record.MimeType {
				return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			mimeType := firstNonEmpty(strings.TrimSpace(source.Record.MimeType), strings.TrimSpace(ref.GetMimeType()))
			payload, readErr := readTextGenerateArtifactStream(ctx, source.Body, source.Record.SizeBytes)
			if readErr != nil {
				return resolvedTextGenerateArtifact{}, readErr
			}
			return resolvedTextGenerateArtifact{payload: payload, mimeType: mimeType}, nil
		}
		artifact, _, ok := s.scenarioJobs.findArtifact(head.GetAppId(), head.GetSubjectUserId(), artifactID)
		if ok && artifact != nil {
			if uri := strings.TrimSpace(artifact.GetUri()); uri != "" {
				if strings.HasPrefix(strings.ToLower(uri), "data:") {
					return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
				return resolvedTextGenerateArtifact{
					location: uri,
					mimeType: firstNonEmpty(strings.TrimSpace(ref.GetMimeType()), strings.TrimSpace(artifact.GetMimeType())),
				}, nil
			}
			payload := artifact.GetBytes()
			if len(payload) == 0 || len(payload) > runtimeartifact.MaxInlineBytes {
				return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			if err := textbehavior.ReserveOwnedMediaInput(ctx, int64(len(payload))); err != nil {
				return resolvedTextGenerateArtifact{}, err
			}
			return resolvedTextGenerateArtifact{
				payload:  payload,
				mimeType: firstNonEmpty(strings.TrimSpace(ref.GetMimeType()), strings.TrimSpace(artifact.GetMimeType())),
			}, nil
		}
		// User attachment plane (rule.nimi.runtime.agent-participation.r171):
		// owner-carrying upload records resolve from the runtime artifact store,
		// and only when the request head identity equals the upload-time owner.
		if s != nil && s.runtimeArtifacts != nil {
			if record, found := s.runtimeArtifacts.Get(artifactID); found && record.Owner != nil {
				if record.Owner.SubjectUserID != strings.TrimSpace(head.GetSubjectUserId()) ||
					record.Owner.AppID != strings.TrimSpace(head.GetAppId()) ||
					len(record.Bytes) == 0 ||
					len(record.Bytes) > runtimeartifact.MaxInlineBytes {
					return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				mimeType := firstNonEmpty(strings.TrimSpace(record.MimeType), strings.TrimSpace(ref.GetMimeType()))
				if err := textbehavior.ReserveOwnedMediaInput(ctx, int64(len(record.Bytes))); err != nil {
					return resolvedTextGenerateArtifact{}, err
				}
				return resolvedTextGenerateArtifact{payload: record.Bytes, mimeType: mimeType}, nil
			}
		}
		return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return resolvedTextGenerateArtifact{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
}

func (s *Service) reserveOwnedTextArtifact(ctx context.Context, decision accountservice.LocalAppCallerDecision, id, mime string) error {
	record, err := runtimeartifact.StatAuthorizedLocalAppArtifact(ctx, s.runtimeArtifacts, id, runtimeartifact.LocalAppArtifactOwner{AccountID: decision.AccountID, RegisteredAppSubject: decision.RegisteredAppSubject})
	if err != nil {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	}
	if mime != "" && mime != record.MimeType {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return textbehavior.ReserveOwnedMediaInput(ctx, record.SizeBytes)
}

func classifyTextGenerateArtifactMedia(explicitMime string, resolvedMime string, resolvedPath string) (runtimev1.ChatContentPartType, error) {
	mimeType := firstNonEmpty(strings.TrimSpace(explicitMime), strings.TrimSpace(resolvedMime), inferMimeTypeFromLocation(resolvedPath))
	lower := strings.ToLower(strings.TrimSpace(mimeType))
	switch {
	case strings.HasPrefix(lower, "image/"):
		return runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL, nil
	case strings.HasPrefix(lower, "video/"):
		return runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL, nil
	case strings.HasPrefix(lower, "audio/"):
		return runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL, nil
	default:
		return runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_UNSPECIFIED, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
}

func inferMimeTypeFromLocation(location string) string {
	value := strings.TrimSpace(location)
	if value == "" {
		return ""
	}
	if parsed, err := url.Parse(value); err == nil {
		if parsed.Scheme != "" && parsed.Scheme != "file" {
			value = parsed.Path
		}
		if parsed.Scheme == "file" {
			value = parsed.Path
		}
	}
	switch strings.ToLower(filepath.Ext(value)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".bmp":
		return "image/bmp"
	case ".mp4":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	case ".mkv":
		return "video/x-matroska"
	case ".avi":
		return "video/x-msvideo"
	case ".webm":
		return "video/webm"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".m4a":
		return "audio/mp4"
	case ".aac":
		return "audio/aac"
	case ".flac":
		return "audio/flac"
	case ".ogg", ".oga":
		return "audio/ogg"
	case ".opus":
		return "audio/opus"
	default:
		return ""
	}
}

func readTextGenerateArtifactStream(ctx context.Context, source io.Reader, expectedSize int64) ([]byte, error) {
	if ctx == nil || source == nil || expectedSize <= 0 || expectedSize > runtimeartifact.MaxInlineBytes {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	var out bytes.Buffer
	chunkSize := int64(64 * 1024)
	if expectedSize < chunkSize {
		chunkSize = expectedSize
	}
	buf := make([]byte, chunkSize)
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		n, readErr := source.Read(buf)
		if n > 0 {
			total += int64(n)
			if total > expectedSize || total > runtimeartifact.MaxInlineBytes {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			_, _ = out.Write(buf[:n])
		}
		if readErr != nil {
			if readErr == io.EOF {
				break
			}
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, readErr, grpcerr.ReasonOptions{Message: "failed to read Runtime artifact"})
		}
	}
	if total != expectedSize {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("artifact size mismatch"), grpcerr.ReasonOptions{Message: "Runtime artifact size mismatch"})
	}
	return out.Bytes(), nil
}

func inlineTextGenerateImageBytes(payload []byte, mimeType string) (string, error) {
	if len(payload) == 0 || len(payload) > runtimeartifact.MaxInlineBytes {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	resolvedMIME := firstNonEmpty(strings.TrimSpace(mimeType), strings.TrimSpace(http.DetectContentType(payload)))
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(resolvedMIME)), "image/") {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return "data:" + resolvedMIME + ";base64," + base64.StdEncoding.EncodeToString(payload), nil
}

func inlineOwnedTextMediaBytes(payload []byte, mimeType string) (string, error) {
	if mimeType != "audio/wav" && mimeType != "audio/mpeg" && mimeType != "video/mp4" {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if len(payload) == 0 || len(payload) > runtimeartifact.MaxInlineBytes {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(payload), nil
}

func inlineTextGenerateImageURL(location string, mimeType string) (string, error) {
	value := strings.TrimSpace(location)
	if value == "" {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	lower := strings.ToLower(value)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "data:") {
		return value, nil
	}
	pathValue := value
	if strings.HasPrefix(lower, "file://") {
		parsed, err := url.Parse(value)
		if err != nil {
			return "", grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
				Message: "artifact file URL is invalid",
			})
		}
		pathValue = parsed.Path
	}
	if !looksLikeTextGenerateLocalFilesystemPath(pathValue) {
		return value, nil
	}
	file, err := os.Open(pathValue)
	if err != nil {
		return value, nil
	}
	defer func() { _ = file.Close() }()
	payload, err := io.ReadAll(io.LimitReader(file, runtimeartifact.MaxInlineBytes+1))
	if err != nil || len(payload) == 0 {
		return value, nil
	}
	if len(payload) > runtimeartifact.MaxInlineBytes {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	resolvedMIME := firstNonEmpty(strings.TrimSpace(mimeType), inferMimeTypeFromLocation(pathValue), strings.TrimSpace(http.DetectContentType(payload)))
	return inlineTextGenerateImageBytes(payload, resolvedMIME)
}

// Only a path returned by the owned Artifact resolver reaches this helper.
// Public callers cannot supply paths or data URIs. No provider Files upload.
func inlineOwnedTextMediaURL(location, mimeType string) (string, error) {
	if mimeType != "audio/wav" && mimeType != "audio/mpeg" && mimeType != "video/mp4" {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	file, err := os.Open(location)
	if err != nil {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	defer func() { _ = file.Close() }() // Read-only input; the complete bounded read decides success.
	body, err := io.ReadAll(io.LimitReader(file, runtimeartifact.MaxInlineBytes+1))
	if err != nil || len(body) == 0 || len(body) > runtimeartifact.MaxInlineBytes {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return inlineOwnedTextMediaBytes(body, mimeType)
}

func looksLikeTextGenerateLocalFilesystemPath(value string) bool {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return false
	}
	if strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "\\") {
		return true
	}
	return len(trimmed) >= 3 && trimmed[1] == ':' && (trimmed[2] == '\\' || trimmed[2] == '/')
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
