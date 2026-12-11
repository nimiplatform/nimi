package ai

import (
	"bytes"
	"context"
	"fmt"
	"github.com/oklog/ulid/v2"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	_ "golang.org/x/image/webp"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

type serviceArtifactOpener struct {
	svc                 *Service
	head                *runtimev1.ScenarioRequestHead
	includeJobArtifacts bool
	firstPartyNotFound  bool
}

func mediaCustodyArtifactMetaFromRecord(artifactID string, rec runtimeartifact.ArtifactRecord) mediacustody.ArtifactMeta {
	meta := mediacustody.ArtifactMeta{
		ArtifactID:    artifactID,
		MIMEType:      strings.TrimSpace(rec.MimeType),
		SizeBytes:     rec.SizeBytes,
		ContentSHA256: strings.TrimSpace(rec.ContentSHA256),
	}
	if rec.Owner != nil {
		meta.Owner = &mediacustody.Owner{
			SubjectUserID:        strings.TrimSpace(rec.Owner.SubjectUserID),
			RegisteredAppSubject: strings.TrimSpace(rec.Owner.RegisteredAppSubject),
			AppID:                strings.TrimSpace(rec.Owner.AppID),
		}
	}
	if rec.CanonicalAudio != nil {
		meta.CanonicalAudio = &mediacustody.CanonicalAudio{
			SampleRateHz: rec.CanonicalAudio.SampleRateHz,
			Channels:     rec.CanonicalAudio.Channels,
			FrameCount:   rec.CanonicalAudio.FrameCount,
			DataOffset:   rec.CanonicalAudio.DataOffset,
		}
	}
	return meta
}

func (s *Service) mediaCustodyCaller(ctx context.Context, head *runtimev1.ScenarioRequestHead) mediacustody.Caller {
	if decision, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
		return mediacustody.Caller{
			SubjectUserID:        strings.TrimSpace(decision.AccountID),
			RegisteredAppSubject: strings.TrimSpace(decision.RegisteredAppSubject),
			AppID:                strings.TrimSpace(decision.AppID),
			ProtectedLocalApp:    true,
		}
	}
	return mediacustody.Caller{
		SubjectUserID: strings.TrimSpace(head.GetSubjectUserId()),
		AppID:         strings.TrimSpace(head.GetAppId()),
	}
}

func (s *Service) mediaCustodyDeps(head *runtimev1.ScenarioRequestHead, includeJobArtifacts bool) mediacustody.CaptureDeps {
	return mediacustody.CaptureDeps{
		Opener: &serviceArtifactOpener{
			svc:                 s,
			head:                head,
			includeJobArtifacts: includeJobArtifacts,
		},
	}
}

func (o *serviceArtifactOpener) OpenArtifact(
	ctx context.Context,
	artifactID string,
	check func(mediacustody.ArtifactMeta) error,
) (*mediacustody.OpenedArtifact, error) {
	if o == nil || o.svc == nil {
		return nil, mediacustody.ErrArtifactNotFound
	}
	if strings.TrimSpace(artifactID) == "" || strings.TrimSpace(artifactID) != artifactID {
		return nil, fmt.Errorf("invalid artifact identifier")
	}
	if decision, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
		var postAuthCheck func(runtimeartifact.ArtifactRecord) error
		if check != nil {
			postAuthCheck = func(rec runtimeartifact.ArtifactRecord) error {
				return check(mediaCustodyArtifactMetaFromRecord(artifactID, rec))
			}
		}
		source, err := o.svc.openAuthorizedLocalAppArtifactChecked(ctx, decision, artifactID, localAppArtifactOperationInput, postAuthCheck)
		if err != nil {
			return nil, err
		}
		meta := mediaCustodyArtifactMetaFromRecord(artifactID, source.Record)
		return &mediacustody.OpenedArtifact{Meta: meta, Body: source.Body}, nil
	}

	if o.svc.runtimeArtifacts != nil {
		source, err := o.svc.runtimeArtifacts.OpenChecked(ctx, artifactID, func(rec runtimeartifact.ArtifactRecord) error {
			if !rec.MusicRecoveryUntil.IsZero() && !time.Now().Before(rec.MusicRecoveryUntil) {
				return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
			}
			if check == nil {
				return nil
			}
			return check(mediaCustodyArtifactMetaFromRecord(artifactID, rec))
		})
		if err == nil && source != nil {
			return &mediacustody.OpenedArtifact{
				Meta: mediaCustodyArtifactMetaFromRecord(artifactID, source.Record),
				Body: source.Body,
			}, nil
		}
		// If the artifact exists in runtimeArtifacts and failed ownership/check, fail closed without fallback.
		if _, found := o.svc.runtimeArtifacts.Stat(artifactID); found {
			return nil, err
		}
	}

	if o.includeJobArtifacts && o.svc.scenarioJobs != nil && o.head != nil {
		if artifact, _, ok := o.svc.scenarioJobs.findArtifact(o.head.GetAppId(), o.head.GetSubjectUserId(), artifactID); ok && artifact != nil && len(artifact.GetBytes()) > 0 {
			meta := mediacustody.ArtifactMeta{
				ArtifactID: artifactID,
				MIMEType:   strings.TrimSpace(artifact.GetMimeType()),
				SizeBytes:  int64(len(artifact.GetBytes())),
				Owner: &mediacustody.Owner{
					SubjectUserID: strings.TrimSpace(o.head.GetSubjectUserId()),
					AppID:         strings.TrimSpace(o.head.GetAppId()),
				},
			}
			if check != nil {
				if err := check(meta); err != nil {
					return nil, err
				}
			}
			return &mediacustody.OpenedArtifact{
				Meta: meta,
				Body: io.NopCloser(bytes.NewReader(append([]byte(nil), artifact.GetBytes()...))),
			}, nil
		}
	}
	o.firstPartyNotFound = true
	return nil, mediacustody.ErrArtifactNotFound
}

// The durable job ID and its reservation are assigned after request admission.
// These private files hold checked bytes only until JobBodyStore accepts them.
type cloudAdmissionBodies struct {
	service *Service
	paths   map[string]string
}

func (b *cloudAdmissionBodies) StageBody(ctx context.Context, req mediacustody.StageBodyRequest) (string, error) {
	file, err := b.service.createMediaStagingFile("cloud-input-*")
	if err != nil {
		return "", err
	}
	id := ulid.Make().String()
	b.paths[id] = file.Name()
	_, copyErr := io.Copy(file, req.Body)
	closeErr := file.Close()
	if copyErr != nil {
		return id, copyErr
	}
	return id, closeErr
}

func (b *cloudAdmissionBodies) DeleteBody(_ context.Context, _ string, id string) error {
	path, ok := b.paths[id]
	if !ok {
		return nil
	}
	delete(b.paths, id)
	return os.Remove(path)
}

func (s *Service) captureCloudJobBodies(ctx context.Context, head *runtimev1.ScenarioRequestHead, request mediacustody.CaptureRequest) ([]pendingJobBodyInput, error) {
	deps := s.mediaCustodyDeps(head, false)
	bodies := &cloudAdmissionBodies{service: s, paths: map[string]string{}}
	deps.Stager = bodies
	request.JobID = ulid.Make().String()
	set, err := mediacustody.Capture(ctx, deps, request)
	if err != nil {
		for id := range bodies.paths {
			_ = bodies.DeleteBody(ctx, request.JobID, id)
		}
		return nil, err
	}
	defer func() { _ = set.Close() }()
	var pending []pendingJobBodyInput
	for _, input := range set.Inputs() {
		item := pendingJobBodyInput{input: input}
		if id := input.CustodyBodyID; id != "" {
			path := bodies.paths[id]
			item.input.CustodyBodyID = ""
			item.open = func(context.Context) (io.ReadCloser, error) { return os.Open(path) }
			item.close = func() { _ = os.Remove(path) }
		}
		pending = append(pending, item)
	}
	return pending, nil
}

// Transfer the retained small synchronous capture to the pending job.
func pendingJobBodyInputsFromCapturedSet(ctx context.Context, set *mediacustody.CapturedSet) ([]pendingJobBodyInput, error) {
	if set == nil {
		return nil, nil
	}
	if err := ctx.Err(); err != nil {
		_ = set.Close()
		return nil, err
	}
	var staged []pendingJobBodyInput
	for _, input := range set.Inputs() {
		item := pendingJobBodyInput{input: input}
		if input.SourceKind == mediacustody.SourceKindArtifact {
			item.open = func(ctx context.Context) (io.ReadCloser, error) { return set.Open(ctx, input) }
		}
		staged = append(staged, item)
	}
	if len(staged) == 0 {
		_ = set.Close()
	} else {
		staged[0].close = func() { _ = set.Close() }
	}
	return staged, nil
}

func (s *Service) captureCloudImageInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.ImageGenerateScenarioSpec,
	dialect nimillm.BaseDialect,
	quirks *nimillm.DialectQuirks,
) (*mediacustody.CapturedSet, error) {
	if spec == nil || len(spec.GetInputs()) == 0 {
		return nil, nil
	}
	surface := dialect.Surface(quirks)
	budget := dialect.CustodyBudget(quirks)

	// Pre-count reference + source items so single-image edits retain
	// cloudSlotImageReference and multi-reference edits use cloudSlotOrderedImageReference.
	sourceCount := 0
	refCount := 0
	for idx, item := range spec.GetInputs() {
		if item == nil {
			continue
		}
		if ref := item.GetRef(); ref != nil {
			if rawID := ref.GetArtifactId(); rawID != "" && rawID != strings.TrimSpace(rawID) {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
			}
		}
		if role, ok := mediacustody.RoleFromProto(item.GetRole()); ok {
			if roleSurface, supported := surface.SupportedInputRoles[role]; supported && len(roleSurface.MediaKinds) > 0 && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED {
				if parsedKind, validKind := mediacustody.MediaKindFromProto(item.GetMediaKind()); validKind && !slices.Contains(roleSurface.MediaKinds, parsedKind) {
					return nil, aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED, aidiagnostic.ExecutionDiagnostic{
						Layer: aidiagnostic.DialectSurface, Dialect: dialect.ID(), Field: fmt.Sprintf("inputs[%d].media_kind", idx),
					}, fmt.Sprintf("%s role %q does not support media kind %q", dialect.ID(), role, parsedKind))
				}
			}
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			sourceCount++
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
			refCount++
		}
	}

	captureInputs, err := mediacustody.CaptureInputsFromProto(spec.GetInputs())
	if err != nil {
		return nil, err
	}
	for i := range captureInputs {
		slot := cloudSlotImageReference
		switch captureInputs[i].Role {
		case mediacustody.RoleSource:
			slot = cloudSlotImageReference
		case mediacustody.RoleReference:
			if sourceCount == 0 && refCount == 1 {
				slot = cloudSlotImageReference
			} else {
				slot = cloudSlotOrderedImageReference
			}
		case mediacustody.RoleMask:
			slot = cloudSlotImageMask
		case mediacustody.RoleMarkup:
			slot = cloudSlotImageMarkup
		}
		if captureInputs[i].Attributes == nil {
			captureInputs[i].Attributes = map[string]string{}
		}
		captureInputs[i].Attributes["cloud_slot"] = slot
	}

	opener := &serviceArtifactOpener{
		svc:                 s,
		head:                head,
		includeJobArtifacts: false,
	}
	caller := s.mediaCustodyCaller(ctx, head)
	set, err := mediacustody.Capture(ctx, mediacustody.CaptureDeps{Opener: opener}, mediacustody.CaptureRequest{
		Caller:  caller,
		Dialect: dialect.ID(),
		Budget:  budget,
		Inputs:  captureInputs,
	})
	if err != nil {
		if !caller.ProtectedLocalApp && opener.firstPartyNotFound {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		return nil, err
	}
	return set, nil
}

func validateCloudImageSpecFields(
	ctx context.Context,
	dialectID string,
	surface nimillm.WireSurface,
	spec *runtimev1.ImageGenerateScenarioSpec,
	captured *mediacustody.CapturedSet,
) error {
	if spec == nil {
		return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.ExecutionDiagnostic{
			Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "spec",
		}, "image.generate spec is required")
	}
	if strings.TrimSpace(spec.GetPrompt()) == "" {
		return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.ExecutionDiagnostic{
			Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "prompt",
		}, "image.generate prompt is required")
	}
	if spec.N != nil && spec.GetN() < 0 {
		return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.ExecutionDiagnostic{
			Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "n",
		}, "image count n must be non-negative")
	}
	if spec.N != nil && surface.MaxOutputs > 0 && int(spec.GetN()) > surface.MaxOutputs {
		return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
			Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "n",
		}, fmt.Sprintf("%s supports at most %d output images", dialectID, surface.MaxOutputs))
	}
	checkField := func(name string, present bool) error {
		if present && !surface.SupportsField(name) {
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: name,
			}, fmt.Sprintf("%s does not support %s", dialectID, name))
		}
		return nil
	}
	if background := spec.GetBackground(); background != "" && (!surface.SupportsField("background") || !slices.Contains(surface.SupportedBackgrounds, background)) {
		return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
			Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "background",
		}, fmt.Sprintf("%s does not support background %q", dialectID, background))
	}
	if err := checkField("negative_prompt", strings.TrimSpace(spec.GetNegativePrompt()) != ""); err != nil {
		return err
	}
	if err := checkField("aspect_ratio", strings.TrimSpace(spec.GetAspectRatio()) != ""); err != nil {
		return err
	}
	if err := checkField("quality", strings.TrimSpace(spec.GetQuality()) != ""); err != nil {
		return err
	}
	if err := checkField("style", strings.TrimSpace(spec.GetStyle()) != ""); err != nil {
		return err
	}
	if err := checkField("seed", spec.Seed != nil); err != nil {
		return err
	}
	if err := checkField("strength", spec.Strength != nil); err != nil {
		return err
	}
	if outFmt := strings.ToLower(strings.TrimSpace(spec.GetOutputFormat())); outFmt != "" && len(surface.SupportedOutputFormats) > 0 {
		if outFmt == "jpg" {
			outFmt = "jpeg"
		}
		if !slices.Contains(surface.SupportedOutputFormats, outFmt) {
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "output_format",
			}, fmt.Sprintf("%s does not support output_format %q", dialectID, spec.GetOutputFormat()))
		}
	}
	if dialectID == nimillm.DialectOpenAIImages {
		hasEditImage := false
		hasMaskOrMarkup := false
		var primaryW, primaryH int32
		capturedInputs := captured.Inputs()
		for _, in := range capturedInputs {
			switch in.Role {
			case mediacustody.RoleSource, mediacustody.RoleReference:
				hasEditImage = true
				if primaryW == 0 && in.Width > 0 && in.Height > 0 {
					primaryW = in.Width
					primaryH = in.Height
				}
			case mediacustody.RoleMask, mediacustody.RoleMarkup:
				hasMaskOrMarkup = true
			}
		}
		if hasMaskOrMarkup && !hasEditImage {
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "mask",
			}, "openai.images edit requires at least one source or reference image")
		}
		if (hasEditImage || hasMaskOrMarkup) && strings.TrimSpace(spec.GetStyle()) != "" {
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "style",
			}, "openai.images /images/edits does not support style")
		}
		outFmt := strings.ToLower(strings.TrimSpace(spec.GetOutputFormat()))
		if (outFmt == "svg" || outFmt == "gif") && (hasEditImage || hasMaskOrMarkup) {
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "output_format",
			}, fmt.Sprintf("openai.images %s output is generation-only", outFmt))
		}
		if (outFmt == "svg" || outFmt == "gif") && spec.N != nil && spec.GetN() != 1 {
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
				Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "n",
			}, fmt.Sprintf("openai.images %s output requires n=1", outFmt))
		}
		if outFmt == "gif" {
			if sz := strings.TrimSpace(spec.GetSize()); sz != "" && sz != "auto" {
				return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{
					Layer: aidiagnostic.DialectSurface, Dialect: dialectID, Field: "size",
				}, "openai.images gif output only supports omitted or auto size")
			}
		}
		for _, in := range capturedInputs {
			switch in.Role {
			case mediacustody.RoleMarkup:
				raw, err := captured.Bytes(ctx, in)
				if err != nil || in.MIMEType != "image/png" || !pngHasTransparentPixel(raw) {
					return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, aidiagnostic.ExecutionDiagnostic{
						Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "markup",
					}, "openai.images markup overlay must be a PNG with transparent pixels")
				}
				if primaryW > 0 && primaryH > 0 && (in.Width != primaryW || in.Height != primaryH) {
					return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, aidiagnostic.ExecutionDiagnostic{
						Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "markup",
					}, "openai.images markup overlay dimensions must match the source image")
				}
			case mediacustody.RoleMask:
				if in.MIMEType != "image/png" {
					return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, aidiagnostic.ExecutionDiagnostic{
						Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "mask",
					}, "openai.images mask must be a PNG image")
				}
				if primaryW > 0 && primaryH > 0 && (in.Width != primaryW || in.Height != primaryH) {
					return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, aidiagnostic.ExecutionDiagnostic{
						Layer: aidiagnostic.CustodyOrInput, Dialect: dialectID, Field: "mask",
					}, "openai.images mask dimensions must match the source image")
				}
			}
		}
	}
	return nil
}

func pngHasTransparentPixel(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return false
	}
	bounds := img.Bounds()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			_, _, _, a := img.At(x, y).RGBA()
			if a < 65535 {
				return true
			}
		}
	}
	return false
}

func buildCloudImageRequest(spec *runtimev1.ImageGenerateScenarioSpec) *nimillm.ImageRequest {
	if spec == nil {
		return &nimillm.ImageRequest{}
	}
	req := &nimillm.ImageRequest{
		Prompt:         spec.GetPrompt(),
		NegativePrompt: spec.GetNegativePrompt(),
		N:              spec.GetN(),
		Size:           spec.GetSize(),
		AspectRatio:    spec.GetAspectRatio(),
		Quality:        spec.GetQuality(),
		Style:          spec.GetStyle(),
		OutputFormat:   spec.GetOutputFormat(),
		Background:     spec.GetBackground(),
	}
	if spec.Seed != nil {
		v := spec.GetSeed()
		req.Seed = &v
	}
	if spec.Strength != nil {
		v := spec.GetStrength()
		req.Strength = &v
	}
	if c := strings.TrimSpace(spec.GetComplexity()); c != "" {
		if req.RenderOptions == nil {
			req.RenderOptions = map[string]string{}
		}
		req.RenderOptions["complexity"] = c
	}
	if spec.FrameCount != nil {
		if req.RenderOptions == nil {
			req.RenderOptions = map[string]string{}
		}
		req.RenderOptions["frame_count"] = fmt.Sprintf("%d", spec.GetFrameCount())
	}
	if spec.FrameDurationMs != nil {
		if req.RenderOptions == nil {
			req.RenderOptions = map[string]string{}
		}
		req.RenderOptions["frame_duration_ms"] = fmt.Sprintf("%d", spec.GetFrameDurationMs())
	}
	return req
}

func applyCloudImageDefaults(spec *runtimev1.ImageGenerateScenarioSpec, defaults *structpb.Struct) error {
	if spec == nil || defaults == nil || len(defaults.GetFields()) == 0 {
		return nil
	}
	for key, value := range defaults.GetFields() {
		if value == nil {
			continue
		}
		switch key {
		case "negativePrompt", "negative_prompt":
			if spec.GetNegativePrompt() == "" {
				if s := strings.TrimSpace(value.GetStringValue()); s != "" {
					spec.NegativePrompt = s
				}
			}
		case "n":
			if spec.N == nil {
				if n, ok := integerDefault(value); ok && n >= 1 {
					spec.N = proto.Int32(int32(n))
				}
			}
		case "size":
			if spec.GetSize() == "" {
				if s := strings.TrimSpace(value.GetStringValue()); s != "" {
					spec.Size = s
				}
			}
		case "aspectRatio", "aspect_ratio":
			if spec.GetAspectRatio() == "" {
				if s := strings.TrimSpace(value.GetStringValue()); s != "" {
					spec.AspectRatio = s
				}
			}
		case "quality":
			if spec.GetQuality() == "" {
				if s := strings.TrimSpace(value.GetStringValue()); s != "" {
					spec.Quality = s
				}
			}
		case "style":
			if spec.GetStyle() == "" {
				if s := strings.TrimSpace(value.GetStringValue()); s != "" {
					spec.Style = s
				}
			}
		case "outputFormat", "output_format":
			if spec.GetOutputFormat() == "" {
				if s := strings.TrimSpace(value.GetStringValue()); s != "" {
					spec.OutputFormat = s
				}
			}
		case "seed":
			if spec.Seed == nil {
				if n, ok := integerDefault(value); ok {
					spec.Seed = proto.Int64(int64(n))
				}
			}
		}
	}
	background, err := imageBackgroundWithDefaults(spec.GetBackground(), defaults)
	if err != nil {
		return err
	}
	spec.Background = background
	return nimillm.ValidateImageBackground(background, spec.GetOutputFormat())
}

func imageBackgroundWithDefaults(requested string, defaults *structpb.Struct) (string, error) {
	if requested != "" {
		return requested, nil
	}
	value, ok := defaults.GetFields()["background"]
	if !ok {
		return "", nil
	}
	background, ok := value.GetKind().(*structpb.Value_StringValue)
	if !ok || nimillm.ValidateImageBackground(background.StringValue, "") != nil {
		return "", invalidAppAIConfigError()
	}
	return background.StringValue, nil
}

func rejectUnsupportedImageBackground(requested string, defaults *structpb.Struct) error {
	background, err := imageBackgroundWithDefaults(requested, defaults)
	if err != nil {
		return err
	}
	if background != "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return nil
}
