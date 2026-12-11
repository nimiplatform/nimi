package nimillm

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/oklog/ulid/v2"
)

type viduVoiceDialect struct{ live bool }

func (d *viduVoiceDialect) ID() string {
	if d.live {
		return "vidu.s3_voice"
	}
	return "vidu.voice"
}
func (d *viduVoiceDialect) Capability() string { return "voice.create" }
func (d *viduVoiceDialect) NormalizeError(status int, body []byte, headers http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, headers)
}
func (d *viduVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return viduJobSurface([]string{"reference_audio", "reference_text", "preview_text", "preferred_name"}, viduMediaRole(mediacustody.RoleReference, mediacustody.MediaKindAudio, 1, 20<<20, true, "audio/mpeg", "audio/wav", "audio/mp4"))
}
func (d *viduVoiceDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 20<<20)
}
func (d *viduVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	if d.live {
		return VoiceHandlePolicy{Lifetime: VoiceHandleLifetimePersistent, SupportsReferenceAudio: true, SupportsInspect: true, SupportsDelete: true}
	}
	// The provider retains the offline voice across Runtime sessions until its creation receipt expires.
	return VoiceHandlePolicy{Lifetime: VoiceHandleLifetimePersistent, SupportsReferenceAudio: true, DefaultTTL: 168 * time.Hour}
}
func (d *viduVoiceDialect) CreateVoice(ctx context.Context, target DialectTarget, req *VoiceCreateRequest, media mediacustody.ResolvedMedia) (*VoiceCreateResult, error) {
	if req == nil || req.WorkflowKind != VoiceWorkflowReferenceAudio {
		return nil, visualSurfaceError(d.ID(), "source", "one reference recording is required")
	}
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(refs) != 1 {
		return nil, visualSurfaceError(d.ID(), "reference", "one reference recording is required")
	}
	if err := validateResolvedMediaAgainstSurface(d.ID(), d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	target.AuthKind = AuthKindToken
	id := ulid.Make().String()
	if d.live {
		name := "v" + id[11:]
		audio, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[0], refs[0].MIMEType)
		if err != nil {
			return nil, err
		}
		payload := map[string]any{"audio_url": audio, "voice": name}
		if req.Language != "" {
			payload["language"] = req.Language
		}
		if req.PreviewText != "" {
			payload["text"] = req.PreviewText
		}
		var out struct {
			Voice string `json:"voice"`
		}
		if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(target.Endpoint, "/live/v1/voices/clone"), "", payload, &out); err != nil {
			return nil, err
		}
		if out.Voice != name {
			return nil, dialectWireDecodeError(d.ID(), "voice", "unexpected cloned voice identifier", nil)
		}
		return &VoiceCreateResult{ProviderVoiceRef: "vidu-s3:" + name, Metadata: map[string]string{"voice_scope": "realtime"}}, nil
	}
	if req.Language != "" {
		return nil, visualSurfaceError(d.ID(), "language", "offline cloning has no language hint")
	}
	source, err := viduFileURI(ctx, d, target, media, refs[0])
	if err != nil {
		return nil, err
	}
	name := "v" + id
	var out struct {
		Voice   string `json:"voice_id"`
		Job     string `json:"task_id"`
		State   string `json:"state"`
		Created string `json:"created_at"`
		Preview string `json:"demo_audio"`
	}
	body := map[string]string{"audio_url": source, "voice_id": name, "text": req.PreviewText}
	started := time.Now().UTC()
	if _, _, err = doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(target.Endpoint, "/ent/v2/audio-clone"), "", body, &out); err != nil {
		return nil, err
	}
	if out.State != "success" || out.Voice != name {
		return nil, dialectWireDecodeError(d.ID(), "voice_id", "voice cloning has not confirmed the requested handle", nil)
	}
	if out.Created != "" {
		started, err = time.Parse(time.RFC3339Nano, out.Created)
		if err != nil {
			return nil, dialectWireDecodeError(d.ID(), "created_at", "invalid voice creation time", nil)
		}
	}
	result := &VoiceCreateResult{ProviderVoiceRef: "vidu-offline:" + name, ProviderJobID: out.Job, ExpiresAt: started.Add(168 * time.Hour), Metadata: map[string]string{"voice_scope": "offline"}}
	if out.Preview != "" {
		raw, _, err := downloadDialectBinaryURL(ctx, d, target, out.Preview, "audio/*", maxDialectAudioRespBytes, false, "")
		if err != nil {
			return nil, err
		}
		mime, _, _, _, err := validateDialectMusicAudio(ctx, d.ID(), raw, "")
		if err != nil {
			return nil, err
		}
		result.PreviewAudio, result.PreviewMIME = raw, mime
	}
	return result, nil
}
func (d *viduVoiceDialect) InspectVoice(ctx context.Context, target DialectTarget, ref string) (*VoiceInspectResult, error) {
	if !d.live {
		return nil, dialectSurfaceError(d.ID(), "inspect", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "offline voice lifetime follows the creation receipt")
	}
	name, ok := strings.CutPrefix(ref, "vidu-s3:")
	if !ok || name == "" {
		return nil, visualSurfaceError(d.ID(), "voice", "voice belongs to another usage scope")
	}
	target.AuthKind = AuthKindToken
	var out struct {
		Voices []struct {
			Voice string `json:"voice"`
		} `json:"voices"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, JoinURL(target.Endpoint, "/live/v1/voices"), "", nil, &out); err != nil {
		return nil, err
	}
	for _, voice := range out.Voices {
		if voice.Voice == name {
			return &VoiceInspectResult{ProviderVoiceRef: ref, State: "active"}, nil
		}
	}
	return &VoiceInspectResult{ProviderVoiceRef: ref, State: "not_found"}, nil
}
func (d *viduVoiceDialect) DeleteVoice(ctx context.Context, target DialectTarget, ref string) error {
	if !d.live {
		return dialectSurfaceError(d.ID(), "delete", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "offline voice expires at its recorded deadline")
	}
	name, ok := strings.CutPrefix(ref, "vidu-s3:")
	if !ok || name == "" {
		return visualSurfaceError(d.ID(), "voice", "voice belongs to another usage scope")
	}
	target.AuthKind = AuthKindToken
	_, _, err := doDialectJSONRequest(ctx, d, target, http.MethodDelete, JoinURL(target.Endpoint, "/live/v1/voices/"+url.PathEscape(name)), "", nil, nil)
	return err
}
