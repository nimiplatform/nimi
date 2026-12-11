package nimillm

import (
	"context"
	"net/http"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

type VisualSessionInput struct {
	Request         *runtimev1.OpenVisualSessionRequest
	PortraitURI     string
	ReferenceImages []string
	Voice           string
}
type VisualSessionDialect interface {
	BaseDialect
	OpenVisual(context.Context, DialectTarget, VisualSessionInput) (VisualControl, *runtimev1.VisualPresentation, error)
}

func (d *ViduPortraitDialect) OpenVisual(ctx context.Context, target DialectTarget, input VisualSessionInput) (VisualControl, *runtimev1.VisualPresentation, error) {
	target.AuthKind = AuthKindToken
	id, err := prepareViduAvatar(ctx, d, target, input.PortraitURI)
	if err != nil {
		return nil, nil, err
	}
	body := map[string]any{"model": wireModelID(target), "avatar_id": id, "managed_rtc": map[string]string{"provider": "artc"}}
	if res := input.Request.GetPortrait().GetResolution(); res != "" {
		body["resolution"] = res
	}
	return openViduLive(ctx, d, target, "/live/s_avatar/component", "component", body, id)
}

type viduHostedAvatar struct{}

func (d *viduHostedAvatar) ID() string         { return "vidu.hosted_avatar" }
func (d *viduHostedAvatar) Capability() string { return "realtime.interact" }
func (d *viduHostedAvatar) NormalizeError(status int, body []byte, headers http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, headers)
}
func (d *viduHostedAvatar) Surface(_ *DialectQuirks) WireSurface {
	return viduJobSurface([]string{"visual_output", "voice_ref", "initial_instruction"})
}
func (d *viduHostedAvatar) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 20<<20)
}
func (d *viduHostedAvatar) OpenVisual(ctx context.Context, target DialectTarget, input VisualSessionInput) (VisualControl, *runtimev1.VisualPresentation, error) {
	hosted := input.Request.GetHostedConversation()
	if hosted == nil || input.PortraitURI == "" || strings.TrimSpace(hosted.Persona) == "" {
		return nil, nil, visualSurfaceError(d.ID(), "persona", "hosted visual dialogue needs a portrait and persona")
	}
	avatar := map[string]any{"persona": hosted.Persona}
	if input.Voice != "" {
		if strings.HasPrefix(input.Voice, "vidu-offline:") {
			return nil, nil, visualSurfaceError(d.ID(), "voice", "offline voice is not a hosted dialogue voice")
		}
		avatar["voice"] = strings.TrimPrefix(input.Voice, "vidu-s3:")
	}
	target.AuthKind = AuthKindToken
	id, err := prepareViduAvatar(ctx, d, target, input.PortraitURI)
	if err != nil {
		return nil, nil, err
	}
	avatar["id"] = id
	body := map[string]any{"model": wireModelID(target), "call_mode": "video", "avatar": avatar, "rtc": map[string]string{"provider": "artc"}}
	if hosted.Resolution != "" {
		body["resolution"] = hosted.Resolution
	}
	return openViduLive(ctx, d, target, "/live/s_avatar/realtime", "hosted", body, id)
}

func (d *viduTransformDialect) OpenVisual(ctx context.Context, target DialectTarget, input VisualSessionInput) (VisualControl, *runtimev1.VisualPresentation, error) {
	edit := input.Request.GetCameraTransform()
	if edit == nil {
		return nil, nil, visualSurfaceError(d.ID(), "camera", "missing camera transform")
	}
	prompt, err := viduEditPrompt(edit.GetTransformKind(), edit.Instruction, len(input.ReferenceImages))
	if err != nil {
		return nil, nil, err
	}
	target.AuthKind = AuthKindRawKey
	return openViduLive(ctx, d, target, "/live/v1/streams", "editing", map[string]any{"model": wireModelID(target), "prompt": prompt, "images": input.ReferenceImages, "enhance": true, "resolution": "720p", "managed_rtc": map[string]string{"provider": "artc"}}, "")
}

type visualCommandReceipt struct {
	source     string
	generation uint64
	result     chan bool
}

func (s *ViduVisualSession) ChangeScene(ctx context.Context, req *runtimev1.AppendVisualSessionInputRequest, images []string) error {
	s.mu.Lock()
	if s.closed || s.generation != req.Generation || req.Sequence <= s.sequence || s.pending != nil {
		s.mu.Unlock()
		return errorsNewVisualInput()
	}
	var kind int
	var source string
	var payload map[string]any
	if scene := req.GetScene(); scene != nil && s.form != "editing" && len(images) == 1 {
		category := map[runtimev1.VisualReferenceKind]string{runtimev1.VisualReferenceKind_VISUAL_REFERENCE_KIND_OBJECT: "object", runtimev1.VisualReferenceKind_VISUAL_REFERENCE_KIND_GARMENT: "garment", runtimev1.VisualReferenceKind_VISUAL_REFERENCE_KIND_BACKGROUND: "background"}[scene.Kind]
		if category == "" {
			s.mu.Unlock()
			return errorsNewVisualInput()
		}
		kind, source = 11, "prompt_operation"
		payload = map[string]any{"prompt_operation": map[string]any{"op_type": "switch", "images": []any{map[string]any{"image_uri": images[0], "image_id": category, "kind": category, "user_text": scene.Instruction}}}}
	} else if edit := req.GetCameraEdit(); edit != nil && s.form == "editing" {
		prompt, err := viduEditPrompt(edit.GetTransformKind(), edit.Instruction, len(images))
		if err != nil {
			s.mu.Unlock()
			return err
		}
		kind, source = 19, "editing"
		payload = map[string]any{"editing": map[string]any{"prompt": prompt, "images": images, "enhance": true}}
	} else {
		s.mu.Unlock()
		return errorsNewVisualInput()
	}
	receipt := &visualCommandReceipt{source: source, generation: s.generation, result: make(chan bool, 1)}
	s.pending = receipt
	err := s.control(kind, payload)
	s.pendingSequence = s.wireSequence
	s.sequence = req.Sequence
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.pending == receipt {
			s.pending = nil
		}
		s.mu.Unlock()
	}()
	if err != nil {
		return err
	}
	timer := time.NewTimer(30 * time.Second)
	defer timer.Stop()
	select {
	case success := <-receipt.result:
		if !success {
			return visualSurfaceError(s.dialect.ID(), "scene", "scene change was rejected or superseded")
		}
		return nil
	case <-s.done:
		return errorsNewVisualInput()
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return visualSurfaceError(s.dialect.ID(), "scene", "provider has not confirmed the scene change")
	}
}
func errorsNewVisualInput() error {
	return visualSurfaceError("visual-session", "generation", "session cannot accept this visual input")
}
