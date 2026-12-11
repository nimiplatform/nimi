package ai

import (
	"encoding/json"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
)

const worldManifestMIME = "application/vnd.nimi.world+json"

func buildScenarioOutputFromArtifacts(
	job *runtimev1.ScenarioJob,
	artifacts []*runtimev1.ScenarioArtifact,
) *runtimev1.ScenarioOutput {
	if job == nil {
		return nil
	}

	clonedArtifacts := cloneScenarioArtifacts(artifacts)

	switch job.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_ImageUpscale{ImageUpscale: &runtimev1.MediaUpscaleResult{Artifacts: clonedArtifacts}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_VideoUpscale{VideoUpscale: &runtimev1.MediaUpscaleResult{Artifacts: clonedArtifacts}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP:
		if job.GetVideoFaceSwapSummary() == nil {
			return nil
		}
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_VideoFaceSwap{
				VideoFaceSwap: &runtimev1.VideoFaceSwapResult{
					Artifacts: clonedArtifacts,
					Summary:   proto.Clone(job.GetVideoFaceSwapSummary()).(*runtimev1.VideoFaceSwapSummary),
				},
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_ImageFaceSwap{ImageFaceSwap: &runtimev1.ImageFaceSwapResult{Artifacts: clonedArtifacts}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE:
		text := ""
		if len(artifacts) > 0 && artifacts[0] != nil {
			text = string(artifacts[0].GetBytes())
		}
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_TextGenerate{
				TextGenerate: canonicalTextGenerateOutput(text, nil),
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateResult{
					Artifacts: clonedArtifacts,
				},
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_VideoPortraitAnimate{VideoPortraitAnimate: &runtimev1.VideoGenerateResult{Artifacts: clonedArtifacts}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_VideoTransform{VideoTransform: &runtimev1.VideoGenerateResult{Artifacts: clonedArtifacts}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_VideoGenerate{
				VideoGenerate: &runtimev1.VideoGenerateResult{
					Artifacts: clonedArtifacts,
				},
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_SpeechSynthesize{
				SpeechSynthesize: &runtimev1.SpeechSynthesizeResult{
					Artifacts: clonedArtifacts,
				},
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_SpeechTranscribe{
				SpeechTranscribe: &runtimev1.SpeechTranscribeResult{
					Text:          job.GetTranscription().GetText(),
					Artifacts:     clonedArtifacts,
					Transcription: job.GetTranscription(),
				},
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_MusicTranscribe{MusicTranscribe: &runtimev1.MusicTranscribeResult{Artifacts: clonedArtifacts, Transcription: cloneMusicTranscription(job.GetMusicTranscription())}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_AudioVoiceConvert{AudioVoiceConvert: &runtimev1.AudioVoiceConvertResult{Artifacts: clonedArtifacts, Conversion: cloneVoiceConversion(job.GetVoiceConversion())}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_MusicGenerate{MusicGenerate: &runtimev1.MusicGenerateResult{Artifacts: clonedArtifacts, Generation: cloneMusicGeneration(job.GetMusicGeneration())}},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_AudioSeparate{AudioSeparate: &runtimev1.AudioSeparateResult{Artifacts: clonedArtifacts, Separation: job.GetAudioSeparation()}},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		return &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_SoundEffectGenerate{SoundEffectGenerate: &runtimev1.SoundEffectGenerateResult{Artifacts: clonedArtifacts}}}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE:
		if job.GetTextAnnotation() == nil {
			return nil
		}
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_TextAnnotation{
				TextAnnotation: cloneTextAnnotationResult(job.GetTextAnnotation()),
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED:
		if job.GetSpeakerEmbedding() == nil {
			return nil
		}
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_AudioSpeakerEmbed{
				AudioSpeakerEmbed: cloneAudioSpeakerEmbedResult(job.GetSpeakerEmbedding()),
			},
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_WorldGenerate{
				WorldGenerate: buildWorldGenerateResult(clonedArtifacts),
			},
		}
	default:
		return nil
	}
}

func buildWorldGenerateResult(artifacts []*runtimev1.ScenarioArtifact) *runtimev1.WorldGenerateResult {
	result := &runtimev1.WorldGenerateResult{
		Artifacts: cloneScenarioArtifacts(artifacts),
		SpzUrls:   map[string]string{},
	}
	for _, artifact := range artifacts {
		if artifact == nil || !strings.EqualFold(strings.TrimSpace(artifact.GetMimeType()), worldManifestMIME) || len(artifact.GetBytes()) == 0 {
			continue
		}
		var payload struct {
			WorldID           string            `json:"world_id"`
			DisplayName       string            `json:"display_name"`
			WorldMarbleURL    string            `json:"world_marble_url"`
			Caption           string            `json:"caption"`
			ThumbnailURL      string            `json:"thumbnail_url"`
			PanoURL           string            `json:"pano_url"`
			ColliderMeshURL   string            `json:"collider_mesh_url"`
			SPZURLs           map[string]string `json:"spz_urls"`
			SemanticsMetadata struct {
				GroundPlaneOffset float64 `json:"ground_plane_offset"`
				MetricScaleFactor float64 `json:"metric_scale_factor"`
			} `json:"semantics_metadata"`
		}
		if err := json.Unmarshal(artifact.GetBytes(), &payload); err != nil {
			continue
		}
		result.WorldId = strings.TrimSpace(payload.WorldID)
		result.DisplayName = strings.TrimSpace(payload.DisplayName)
		result.WorldMarbleUrl = strings.TrimSpace(payload.WorldMarbleURL)
		result.Caption = strings.TrimSpace(payload.Caption)
		result.ThumbnailUrl = strings.TrimSpace(payload.ThumbnailURL)
		result.PanoUrl = strings.TrimSpace(payload.PanoURL)
		result.ColliderMeshUrl = strings.TrimSpace(payload.ColliderMeshURL)
		if len(payload.SPZURLs) > 0 {
			result.SpzUrls = payload.SPZURLs
		}
		if payload.SemanticsMetadata.GroundPlaneOffset != 0 || payload.SemanticsMetadata.MetricScaleFactor != 0 {
			result.SemanticsMetadata = &runtimev1.WorldGenerateSemanticsMetadata{
				GroundPlaneOffset: payload.SemanticsMetadata.GroundPlaneOffset,
				MetricScaleFactor: payload.SemanticsMetadata.MetricScaleFactor,
			}
		}
		break
	}
	return result
}
