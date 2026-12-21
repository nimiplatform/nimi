package nimillm

import (
	"context"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

const ViduTTSDialectID = "vidu.tts"
const ViduSoundEffectDialectID = "vidu.async_sound_effect"

type viduSpeechDialect struct{}
type viduSoundEffectDialect struct{ viduTaskDialect }

func newViduSpeechDialect() *viduSpeechDialect  { return &viduSpeechDialect{} }
func (d *viduSpeechDialect) ID() string         { return ViduTTSDialectID }
func (d *viduSpeechDialect) Capability() string { return aicapabilities.AudioSynthesize }
func (d *viduSpeechDialect) NormalizeError(status int, body []byte, headers http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, headers)
}
func newViduSoundEffectDialect() *viduSoundEffectDialect {
	return &viduSoundEffectDialect{viduTaskDialect{id: ViduSoundEffectDialectID, capability: aicapabilities.SoundEffectGenerate, mime: "audio/wav", maxBytes: maxDialectAudioRespBytes}}
}
func (d *viduSpeechDialect) Surface(_ *DialectQuirks) WireSurface {
	return viduJobSurface([]string{"text", "voice_ref", "speed", "volume", "pitch", "emotion"})
}
func (d *viduSoundEffectDialect) Surface(_ *DialectQuirks) WireSurface {
	return viduJobSurface([]string{"prompt", "duration_sec", "timing_cues"})
}
func (d *viduSpeechDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 0)
}
func (d *viduSoundEffectDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 0)
}
func (d *viduSpeechDialect) SupportsNativeStream() bool { return false }
func (d *viduSpeechDialect) SynthesizeStream(ctx context.Context, target DialectTarget, req *SpeechRequest, media mediacustody.ResolvedMedia, emit AudioChunkEmitter) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

func (d *viduSpeechDialect) Synthesize(ctx context.Context, target DialectTarget, r *SpeechRequest, media mediacustody.ResolvedMedia) (*SpeechArtifact, error) {
	if r == nil || strings.TrimSpace(r.Text) == "" || utf8.RuneCountInString(r.Text) >= 10000 || r.VoiceRef == "" {
		return nil, dialectInputError(d.ID(), "text", "speech text and a selected voice are required", nil)
	}
	if r.Instructions != "" || (r.TimingMode != "" && r.TimingMode != "none") || r.SampleRateHz != 0 || len(r.Options) > 0 || r.Language != "" {
		return nil, visualSurfaceError(d.ID(), "options", "requested speech options cannot be encoded")
	}
	if err := validateResolvedMediaAgainstSurface(d.ID(), d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	format := strings.ToLower(strings.TrimSpace(r.AudioFormat))
	if format != "" && format != "mp3" {
		return nil, visualSurfaceError(d.ID(), "audio_format", "only native speech output is available")
	}
	if strings.HasPrefix(r.VoiceRef, "vidu-s3:") {
		return nil, visualSurfaceError(d.ID(), "voice_ref", "the selected voice is bound to realtime presentation")
	}
	voice, offline := strings.CutPrefix(r.VoiceRef, "vidu-offline:")
	if offline && (r.VoiceRefKind != runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF || voice == "") {
		return nil, dialectSurfaceError(d.ID(), "voice_ref", runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID, "invalid offline provider voice reference")
	}
	payload := map[string]any{"text": r.Text, "voice_setting_voice_id": voice}
	if r.Speed != nil {
		if *r.Speed < .5 || *r.Speed > 2 {
			return nil, visualSurfaceError(d.ID(), "speed", "speed must be between 0.5 and 2")
		}
		payload["voice_setting_speed"] = *r.Speed
	}
	for key, value := range map[string]*float32{"voice_setting_pitch": r.Pitch, "voice_setting_volume": r.Volume} {
		if value != nil {
			n := float64(*value)
			if n != math.Trunc(n) || (key == "voice_setting_pitch" && (n < -12 || n > 12)) || (key == "voice_setting_volume" && (n < 0 || n > 10)) {
				return nil, visualSurfaceError(d.ID(), key, "unsupported voice setting")
			}
			payload[key] = int(n)
		}
	}
	if r.Emotion != "" {
		payload["voice_setting_emotion"] = r.Emotion
	}
	target.AuthKind = AuthKindToken
	var out struct {
		ID    string `json:"task_id"`
		State string `json:"state"`
		File  string `json:"file_url"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(target.Endpoint, "/ent/v2/audio-tts"), "", payload, &out); err != nil {
		return nil, err
	}
	if ValidateAsyncTaskID(out.ID) != nil {
		return nil, dialectWireDecodeError(d.ID(), "task_id", "invalid speech task id", nil)
	}
	if out.State != "success" {
		switch out.State {
		case "created", "queueing", "processing":
		default:
			return nil, dialectWireDecodeError(d.ID(), "state", "speech synthesis failed", nil)
		}
		task := viduTaskDialect{id: d.ID(), capability: d.Capability(), mime: "audio/mpeg", maxBytes: maxDialectAudioRespBytes}
		receipt, err := buildDialectAsyncReceipt(d, target, out.ID, viduQueryPath, task.mime, task.maxBytes, nil)
		if err != nil {
			return nil, err
		}
		for {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(defaultAsyncPollInterval):
			}
			state, obs, err := task.ObserveTask(ctx, target, receipt)
			if err != nil {
				return nil, err
			}
			if state == AsyncTaskStateFailed {
				return nil, aidiagnostic.New(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, *obs.Diagnostic, "speech task failed")
			}
			if state == AsyncTaskStateSucceeded {
				out.File = obs.ArtifactURIs[obs.Artifacts[0].ArtifactId]
				break
			}
		}
	}
	raw, _, err := downloadDialectBinaryURL(ctx, d, target, out.File, "audio/*", maxDialectAudioRespBytes, false, "")
	if err != nil {
		return nil, err
	}
	mime, rate, channels, duration, err := validateDialectMusicAudio(ctx, d.ID(), raw, format)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{Bytes: raw, MIMEType: mime, SizeBytes: int64(len(raw)), Channels: channels, SampleRateHz: rate, DurationMs: duration}, nil
}

func (d *viduSoundEffectDialect) SubmitSoundEffect(ctx context.Context, target DialectTarget, r *SoundEffectRequest) (*AsyncTaskReceipt, error) {
	if r == nil || r.Loop || r.PromptInfluence != nil || r.OutputFormat != "" || len(r.Options) > 0 {
		return nil, visualSurfaceError(d.ID(), "options", "unsupported sound effect request")
	}
	body := map[string]any{"model": wireModelID(target)}
	duration := float32(10)
	if r.DurationSec != nil {
		duration = *r.DurationSec
		if !(duration >= 2 && duration <= 10) {
			return nil, visualSurfaceError(d.ID(), "duration", "duration must be between 2 and 10 seconds")
		}
		body["duration"] = duration
	}
	if len(r.TimingCues) == 0 {
		if strings.TrimSpace(r.Prompt) == "" || utf8.RuneCountInString(r.Prompt) > 1500 {
			return nil, visualSurfaceError(d.ID(), "prompt", "expected a sound description of at most 1500 characters")
		}
		body["prompt"] = r.Prompt
		return d.submit(ctx, target, "/ent/v2/text2audio", body)
	}
	if strings.TrimSpace(r.Prompt) != "" {
		return nil, visualSurfaceError(d.ID(), "prompt", "timed events each carry their own description")
	}
	type event struct {
		From   float64 `json:"from"`
		To     float64 `json:"to"`
		Prompt string  `json:"prompt"`
	}
	events := make([]event, 0, len(r.TimingCues))
	for _, cue := range r.TimingCues {
		if cue == nil || !(cue.StartSeconds >= 0 && cue.EndSeconds > cue.StartSeconds && cue.EndSeconds <= float64(duration)) || strings.TrimSpace(cue.Prompt) == "" || utf8.RuneCountInString(cue.Prompt) > 1500 {
			return nil, visualSurfaceError(d.ID(), "timing_cues", "sound event is outside the duration or has an invalid description")
		}
		events = append(events, event{From: cue.StartSeconds, To: cue.EndSeconds, Prompt: cue.Prompt})
	}
	body["timing_prompts"] = events
	return d.submit(ctx, target, "/ent/v2/timing2audio", body)
}
