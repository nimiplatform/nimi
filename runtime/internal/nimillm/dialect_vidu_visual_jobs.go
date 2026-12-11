package nimillm

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

const ViduTransformDialectID = "vidu.transform"
const ViduUpscaleDialectID = "vidu.video_upscale"

type viduTransformDialect struct{ viduTaskDialect }
type viduUpscaleDialect struct{ viduTaskDialect }

func viduMediaRole(role mediacustody.Role, kind mediacustody.MediaKind, max int, limit int64, https bool, mime ...string) MediaRoleSurface {
	return MediaRoleSurface{Role: role, MediaKinds: []mediacustody.MediaKind{kind}, MaxItems: max, MaxBytes: limit, AcceptedMIMEs: mime, AllowRemoteHTTPS: https}
}
func viduJobSurface(fields []string, roles ...MediaRoleSurface) WireSurface {
	s := WireSurface{SupportedFields: map[string]bool{}, SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{}, AllowRemoteHTTPS: map[mediacustody.Role]bool{}, MaxOutputs: 1}
	for _, f := range fields {
		s.SupportedFields[f] = true
	}
	for _, r := range roles {
		s.SupportedInputRoles[r.Role] = r
		s.AllowRemoteHTTPS[r.Role] = r.AllowRemoteHTTPS
	}
	return s
}
func (d *ViduPortraitDialect) Surface(_ *DialectQuirks) WireSurface {
	return viduJobSurface([]string{"text", "resolution", "timeline"},
		viduMediaRole(mediacustody.RoleSource, mediacustody.MediaKindImage, 1, 20<<20, true, "image/png", "image/jpeg", "image/webp"),
		viduMediaRole(mediacustody.RolePerformance, mediacustody.MediaKindAudio, 1, 64<<20, true, "audio/wav", "audio/mpeg"))
}
func (d *ViduPortraitDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 80<<20)
}
func (d *viduTransformDialect) Surface(_ *DialectQuirks) WireSurface {
	return viduJobSurface([]string{"transform_kind", "instruction", "text", "voice_ref"},
		viduMediaRole(mediacustody.RoleSource, mediacustody.MediaKindVideo, 1, 256<<20, true, "video/mp4"),
		viduMediaRole(mediacustody.RoleReference, mediacustody.MediaKindImage, 2, 20<<20, false, "image/png", "image/jpeg", "image/webp"),
		viduMediaRole(mediacustody.RoleIdentity, mediacustody.MediaKindImage, 1, 20<<20, true, "image/png", "image/jpeg", "image/webp"),
		viduMediaRole(mediacustody.RolePerformance, mediacustody.MediaKindAudio, 1, 64<<20, true, "audio/mpeg", "audio/wav"))
}
func (d *viduTransformDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 384<<20)
}
func (d *viduUpscaleDialect) Surface(_ *DialectQuirks) WireSurface {
	source := viduMediaRole(mediacustody.RoleSource, mediacustody.MediaKindVideo, 1, 256<<20, true, "video/mp4")
	source.InputTransportByKind = map[mediacustody.MediaKind]MediaInputTransportMode{mediacustody.MediaKindVideo: InputTransportRelayRequired}
	return viduJobSurface([]string{"target_resolution"}, source)
}
func (d *viduUpscaleDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 256<<20)
}

func (d *ViduPortraitDialect) SubmitVisualJob(ctx context.Context, target DialectTarget, spec *runtimev1.ScenarioSpec, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	p := spec.GetVideoPortraitAnimate()
	if err := validateResolvedMediaAgainstSurface(d.ID(), d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	portraits, drives := orderedMediaByRole(media, mediacustody.RoleSource), orderedMediaByRole(media, mediacustody.RolePerformance)
	if p == nil || len(portraits) != 1 || (len(drives) == 0 && p.Text == "") {
		return nil, visualSurfaceError(d.ID(), "source", "portrait and driving speech are required")
	}
	img, err := encodeDialectMediaDataURI(ctx, d.ID(), media, portraits[0], portraits[0].MIMEType)
	if err != nil {
		return nil, err
	}
	body := map[string]any{"model": wireModelID(target), "image": img}
	if len(drives) == 1 {
		audio, err := encodeDialectMediaDataURI(ctx, d.ID(), media, drives[0], drives[0].MIMEType)
		if err != nil {
			return nil, err
		}
		body["audio"] = audio
	}
	if p.Text != "" {
		body["text"] = p.Text
	}
	if p.Resolution != "" {
		body["resolution"] = p.Resolution
	}
	if len(p.Timeline) > 0 {
		type action struct {
			Text      string    `json:"text"`
			TimeRange [2]uint32 `json:"time_range"`
		}
		actions := make([]action, 0, len(p.Timeline))
		for _, cue := range p.Timeline {
			if cue.StartMs%1000 != 0 || cue.EndMs%1000 != 0 {
				return nil, visualSurfaceError(d.ID(), "timeline", "this implementation accepts whole-second cue boundaries")
			}
			actions = append(actions, action{Text: cue.Instruction, TimeRange: [2]uint32{cue.StartMs / 1000, cue.EndMs / 1000}})
		}
		timeline, err := json.Marshal(map[string]any{"actions": actions})
		if err != nil {
			return nil, err
		}
		body["timeline"] = string(timeline)
	}
	return d.submit(ctx, target, "/ent/s_avatar/offline", body)
}

func viduEditPrompt(op runtimev1.VideoTransformOperation, instruction string, imageCount int) (string, error) {
	var task string
	switch op {
	case runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_STYLE_TRANSFER:
		task = "Transfer the visual style."
	case runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_VIRTUAL_TRYON:
		task = "Change the subject's clothing."
	case runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_SUBJECT_REPLACEMENT:
		task = "Replace the subject while preserving their motion."
	case runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_BACKGROUND_REPLACEMENT:
		task = "Replace the background while preserving the foreground."
	default:
		return "", visualSurfaceError(ViduTransformDialectID, "transform_kind", "unsupported editing operation")
	}
	prompt := strings.TrimSpace(task + " " + instruction)
	for i := 1; i <= imageCount; i++ {
		reference := fmt.Sprintf("<Image%d>", i)
		if !strings.Contains(instruction, reference) {
			prompt += " Reference " + reference + "."
		}
	}
	return prompt, nil
}

func (d *viduTransformDialect) SubmitVisualJob(ctx context.Context, target DialectTarget, spec *runtimev1.ScenarioSpec, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	p := spec.GetVideoTransform()
	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	if p == nil || len(sources) != 1 {
		return nil, visualSurfaceError(d.ID(), "source", "one source video is required")
	}
	if err := validateResolvedMediaAgainstSurface(d.ID(), d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	source, err := viduFileURI(ctx, d, target, media, sources[0])
	if err != nil {
		return nil, err
	}
	if p.GetTransformKind() == runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_LIP_SYNC {
		body := map[string]any{"video_url": source}
		audio := orderedMediaByRole(media, mediacustody.RolePerformance)
		if len(audio) > 0 {
			u, err := viduFileURI(ctx, d, target, media, audio[0])
			if err != nil {
				return nil, err
			}
			body["audio_url"] = u
		} else {
			voice := p.GetVoiceRef().GetPresetVoiceId()
			if voice == "" {
				return nil, visualSurfaceError(d.ID(), "voice_ref", "a preset voice or driving audio is required")
			}
			body["text"], body["voice_id"] = p.Text, voice
		}
		if ids := orderedMediaByRole(media, mediacustody.RoleIdentity); len(ids) > 0 {
			u, err := viduFileURI(ctx, d, target, media, ids[0])
			if err != nil {
				return nil, err
			}
			body["ref_photo_url"] = u
		}
		return d.submit(ctx, target, "/ent/v2/lip-sync", body)
	}
	references := orderedMediaByRole(media, mediacustody.RoleReference)
	prompt, err := viduEditPrompt(p.GetTransformKind(), p.Instruction, len(references))
	if err != nil {
		return nil, err
	}
	images := []string{}
	for _, item := range references {
		ref, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, item.MIMEType)
		if err != nil {
			return nil, err
		}
		images = append(images, ref)
	}
	target.AuthKind = AuthKindRawKey
	return d.submit(ctx, target, "/ent/s_editing/offline", map[string]any{"model": wireModelID(target), "video": source, "actions": []any{map[string]any{"time_s": 0, "prompt": prompt, "images": images}}})
}
func (d *viduUpscaleDialect) SubmitVisualJob(ctx context.Context, target DialectTarget, spec *runtimev1.ScenarioSpec, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	p := spec.GetVideoUpscale()
	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	if p.GetTargetResolution() == "" || p.Scale != 0 || len(sources) != 1 {
		return nil, visualSurfaceError(d.ID(), "target_resolution", "cloud upscaling needs a source video and target resolution")
	}
	if sources[0].SourceKind != mediacustody.SourceKindHTTPSURL {
		return nil, visualSurfaceError(d.ID(), "source", "this implementation requires an accessible HTTPS video URL")
	}
	uri := sources[0].RemoteURL
	return d.submit(ctx, target, "/ent/v2/upscale-new", map[string]string{"video_url": uri, "upscale_resolution": p.TargetResolution})
}

func newViduTransformDialect() *viduTransformDialect {
	return &viduTransformDialect{viduTaskDialect{id: ViduTransformDialectID, capability: aicapabilities.VideoTransform, mime: "video/mp4", maxBytes: maxDialectVideoRespBytes}}
}
func newViduUpscaleDialect() *viduUpscaleDialect {
	return &viduUpscaleDialect{viduTaskDialect{id: ViduUpscaleDialectID, capability: aicapabilities.VideoUpscale, mime: "video/mp4", maxBytes: maxDialectVideoRespBytes}}
}
