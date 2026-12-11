//go:build liveprobe

package ai

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/proto"
)

// Each comma-separated case is an explicitly selected paid job.
// Inputs come from the operator's files. Results are written by the usual liveprobe recorder.
func TestLiveProbeViduProductionJobs(t *testing.T) {
	cases := strings.TrimSpace(os.Getenv("NIMI_LIVE_VIDU_CASES"))
	if cases == "" {
		t.Skip("no Vidu production cases selected")
	}
	h, err := newLiveProbeProviderHarness(t, "vidu", connector.ProviderDialectPolicies["vidu"])
	if err != nil {
		t.Fatal(err)
	}
	load := func(t *testing.T, kind, env string, role runtimev1.MediaInputRole) *runtimev1.MediaInputItem {
		t.Helper()
		file := os.Getenv("NIMI_LIVE_VIDU_" + env + "_PATH")
		if file == "" {
			t.Fatal("missing input", env)
		}
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		m := map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4"}[strings.ToLower(filepath.Ext(file))]
		if !strings.HasPrefix(m, kind+"/") {
			t.Fatalf("unexpected %s input extension", kind)
		}
		id := strings.ToLower(env) + "-" + t.Name()[strings.LastIndex(t.Name(), "/")+1:]
		if err := h.service.runtimeArtifacts.Put(id, runtimeartifact.ArtifactRecord{Bytes: data, MimeType: m, Owner: runtimeArtifactOwner(h.scenarioHead(0))}); err != nil {
			t.Fatal(err)
		}
		mediaKind := map[string]runtimev1.MediaKind{"image": runtimev1.MediaKind_MEDIA_KIND_IMAGE, "audio": runtimev1.MediaKind_MEDIA_KIND_AUDIO, "video": runtimev1.MediaKind_MEDIA_KIND_VIDEO}[kind]
		return &runtimev1.MediaInputItem{Role: role, MediaKind: mediaKind, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: id}}}
	}
	for _, name := range strings.Split(cases, ",") {
		t.Run(name, func(t *testing.T) {
			var typ runtimev1.ScenarioType
			var cap, dialect, model string
			var spec runtimev1.ScenarioSpec
			const source = runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE
			const performance = runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_PERFORMANCE
			const ref = runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE
			switch name {
			case "portrait":
				typ = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE
				cap, dialect, model = aicapabilities.VideoPortraitAnimate, "vidu.portrait", "vidu-s3"
				spec.Spec = &runtimev1.ScenarioSpec_VideoPortraitAnimate{VideoPortraitAnimate: &runtimev1.VideoPortraitAnimateScenarioSpec{Inputs: []*runtimev1.MediaInputItem{load(t, "image", "PORTRAIT", source), load(t, "audio", "SPEECH", performance)}, Resolution: "720p", Timeline: []*runtimev1.PortraitActionCue{{StartMs: 0, EndMs: 1000, Instruction: "Smile gently."}}}}
			case "edit", "lipsync":
				typ = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM
				cap, dialect, model = aicapabilities.VideoTransform, "vidu.transform", "vidu-s3"
				v := &runtimev1.VideoTransformScenarioSpec{Inputs: []*runtimev1.MediaInputItem{load(t, "video", "VIDEO", source)}}
				if name == "lipsync" {
					v.TransformKind = runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_LIP_SYNC
					v.Inputs = append(v.Inputs, load(t, "audio", "SPEECH", performance))
				} else {
					v.TransformKind = runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_BACKGROUND_REPLACEMENT
					v.Instruction = "Place the subject in a warmly lit theatre. Preserve the camera movement."
				}
				spec.Spec = &runtimev1.ScenarioSpec_VideoTransform{VideoTransform: v}
			case "upscale":
				typ = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE
				cap, dialect, model = aicapabilities.VideoUpscale, "vidu.video_upscale", "upscale-new"
				upscale := &runtimev1.MediaUpscaleScenarioSpec{TargetResolution: "1080p"}
				if uri := os.Getenv("NIMI_LIVE_VIDU_UPSCALE_HTTPS"); uri != "" {
					upscale.Inputs = []*runtimev1.MediaInputItem{{Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, MediaKind: runtimev1.MediaKind_MEDIA_KIND_VIDEO, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: uri}}}}
				} else {
					upscale.Inputs = []*runtimev1.MediaInputItem{load(t, "video", "VIDEO", source)}
				}
				spec.Spec = &runtimev1.ScenarioSpec_VideoUpscale{VideoUpscale: upscale}
			case "timing":
				typ = runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE
				cap, dialect, model = aicapabilities.SoundEffectGenerate, "vidu.async_sound_effect", "audio1.0"
				spec.Spec = &runtimev1.ScenarioSpec_SoundEffectGenerate{SoundEffectGenerate: &runtimev1.SoundEffectGenerateScenarioSpec{DurationSeconds: proto.Float64(3), TimingCues: []*runtimev1.SoundEffectTimingCue{{StartSeconds: 0, EndSeconds: 1, Prompt: "a small bell"}, {StartSeconds: 2, EndSeconds: 3, Prompt: "footstep on wood"}}}}
			case "first-frame", "first-last":
				typ = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE
				cap, dialect, model = aicapabilities.VideoGenerate, "vidu.async_video", "viduq4-preview"
				video := &runtimev1.VideoGenerateScenarioSpec{
					Prompt:  "A performer turns gently toward the stage lights.",
					Mode:    runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
					Inputs:  []*runtimev1.MediaInputItem{load(t, "image", "PORTRAIT", runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME)},
					Options: &runtimev1.VideoGenerationOptions{Resolution: "540p", DurationSeconds: proto.Int32(3)},
				}
				if name == "first-last" {
					video.Mode = runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST
					video.Options.Resolution = "720p"
					video.Options.DurationSeconds = proto.Int32(5)
					video.Inputs = append(video.Inputs, load(t, "image", "REFERENCE", runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME))
				}
				spec.Spec = &runtimev1.ScenarioSpec_VideoGenerate{VideoGenerate: video}
			case "references":
				typ = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE
				cap, dialect, model = aicapabilities.VideoGenerate, "vidu.async_video", "viduq4-preview"
				spec.Spec = &runtimev1.ScenarioSpec_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{Prompt: "The performer raises the cup on a small stage. Use the two audio cues in order.", Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE, Inputs: []*runtimev1.MediaInputItem{load(t, "image", "PORTRAIT", ref), load(t, "image", "REFERENCE", ref), load(t, "audio", "REFERENCE_AUDIO_1", ref), load(t, "audio", "REFERENCE_AUDIO_2", ref)}, Options: &runtimev1.VideoGenerationOptions{Resolution: "720p", DurationSeconds: proto.Int32(5)}}}
			default:
				t.Fatalf("unknown production case %q", name)
			}
			target, err := h.buildCloudModelTarget(cap, model, dialect, runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Log(time.Now().UTC().Format(time.RFC3339Nano), "submitted", name)
			r := h.probeAsyncScenario(typ, cap, target, &spec)
			if r.err != nil {
				info := classifyLiveProbeFailure(r.err, r.job, nil, h.apiKey)
				t.Fatalf("failed job=%s reason=%v field=%s status=%d detail=%s", r.job.GetJobId(), info.ReasonCode, info.DiagnosticLayer, info.UpstreamStatus, info.Detail)
			}
			t.Log(time.Now().UTC().Format(time.RFC3339Nano), r.detail)
		})
	}
}
