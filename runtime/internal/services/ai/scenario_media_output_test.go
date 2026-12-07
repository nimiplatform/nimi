package ai

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestBuildScenarioOutputFromArtifactsForImage(t *testing.T) {
	job := &runtimev1.ScenarioJob{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
	}
	artifacts := []*runtimev1.ScenarioArtifact{{ArtifactId: "img-art-1"}}

	output := buildScenarioOutputFromArtifacts(job, artifacts)
	value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_ImageGenerate)
	if !ok {
		t.Fatalf("expected image_generate output, got %#v", output.GetOutput())
	}
	if len(value.ImageGenerate.GetArtifacts()) != 1 || value.ImageGenerate.GetArtifacts()[0].GetArtifactId() != "img-art-1" {
		t.Fatalf("unexpected image artifacts: %#v", value.ImageGenerate.GetArtifacts())
	}
}

func TestBuildScenarioOutputFromArtifactsForSpeechTranscribe(t *testing.T) {
	job := &runtimev1.ScenarioJob{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		Transcription: &runtimev1.SpeechTranscript{
			Status: runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED,
			Text:   "hello runtime",
		},
	}
	artifacts := []*runtimev1.ScenarioArtifact{{ArtifactId: "stt-art-1"}}

	output := buildScenarioOutputFromArtifacts(job, artifacts)
	value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_SpeechTranscribe)
	if !ok {
		t.Fatalf("expected speech_transcribe output, got %#v", output.GetOutput())
	}
	if value.SpeechTranscribe.GetText() != "hello runtime" {
		t.Fatalf("unexpected transcription text: %q", value.SpeechTranscribe.GetText())
	}
	if len(value.SpeechTranscribe.GetArtifacts()) != 1 || value.SpeechTranscribe.GetArtifacts()[0].GetArtifactId() != "stt-art-1" {
		t.Fatalf("unexpected transcription artifacts: %#v", value.SpeechTranscribe.GetArtifacts())
	}
}

func TestBuildScenarioOutputFromArtifactsForVideoSpeechAndMusic(t *testing.T) {
	cases := []struct {
		name         string
		scenarioType runtimev1.ScenarioType
		assert       func(*testing.T, *runtimev1.ScenarioOutput)
	}{
		{
			name:         "video",
			scenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
			assert: func(t *testing.T, output *runtimev1.ScenarioOutput) {
				t.Helper()
				value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_VideoGenerate)
				if !ok {
					t.Fatalf("expected video_generate output, got %#v", output.GetOutput())
				}
				if len(value.VideoGenerate.GetArtifacts()) != 1 || value.VideoGenerate.GetArtifacts()[0].GetArtifactId() != "art-1" {
					t.Fatalf("unexpected video artifacts: %#v", value.VideoGenerate.GetArtifacts())
				}
			},
		},
		{
			name:         "speech_synthesize",
			scenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
			assert: func(t *testing.T, output *runtimev1.ScenarioOutput) {
				t.Helper()
				value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_SpeechSynthesize)
				if !ok {
					t.Fatalf("expected speech_synthesize output, got %#v", output.GetOutput())
				}
				if len(value.SpeechSynthesize.GetArtifacts()) != 1 || value.SpeechSynthesize.GetArtifacts()[0].GetArtifactId() != "art-1" {
					t.Fatalf("unexpected speech synthesis artifacts: %#v", value.SpeechSynthesize.GetArtifacts())
				}
			},
		},
		{
			name:         "music",
			scenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
			assert: func(t *testing.T, output *runtimev1.ScenarioOutput) {
				t.Helper()
				value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_MusicGenerate)
				if !ok {
					t.Fatalf("expected music_generate output, got %#v", output.GetOutput())
				}
				if len(value.MusicGenerate.GetArtifacts()) != 1 || value.MusicGenerate.GetArtifacts()[0].GetArtifactId() != "art-1" {
					t.Fatalf("unexpected music artifacts: %#v", value.MusicGenerate.GetArtifacts())
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			output := buildScenarioOutputFromArtifacts(
				&runtimev1.ScenarioJob{ScenarioType: tc.scenarioType},
				[]*runtimev1.ScenarioArtifact{{ArtifactId: "art-1"}},
			)
			tc.assert(t, output)
		})
	}
}

func TestBuildScenarioOutputFromArtifactsForWorld(t *testing.T) {
	manifest := []byte(`{"world_id":"world-123","display_name":"Demo World","world_marble_url":"https://marble.worldlabs.ai/world/world-123","caption":"A test world","thumbnail_url":"https://example.com/thumb.jpg","pano_url":"https://example.com/pano.jpg","collider_mesh_url":"https://example.com/collider.glb","spz_urls":{"full_res":"https://example.com/world.spz"},"model":"marble-1.1","semantics_metadata":{"ground_plane_offset":1.25,"metric_scale_factor":2.5}}`)
	output := buildScenarioOutputFromArtifacts(
		&runtimev1.ScenarioJob{ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE},
		[]*runtimev1.ScenarioArtifact{{
			ArtifactId: "world-art-1",
			MimeType:   worldManifestMIME,
			Bytes:      manifest,
		}},
	)
	value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_WorldGenerate)
	if !ok {
		t.Fatalf("expected world_generate output, got %#v", output.GetOutput())
	}
	if field := value.WorldGenerate.ProtoReflect().Descriptor().Fields().ByName("model"); field != nil {
		t.Fatalf("provider manifest model must not be projected: %v", field)
	}
	if value.WorldGenerate.GetWorldId() != "world-123" {
		t.Fatalf("unexpected world id: %q", value.WorldGenerate.GetWorldId())
	}
	if value.WorldGenerate.GetSpzUrls()["full_res"] != "https://example.com/world.spz" {
		t.Fatalf("unexpected spz urls: %#v", value.WorldGenerate.GetSpzUrls())
	}
	if value.WorldGenerate.GetSemanticsMetadata().GetMetricScaleFactor() != 2.5 {
		t.Fatalf("unexpected semantics metadata: %#v", value.WorldGenerate.GetSemanticsMetadata())
	}
}

func TestBuildScenarioOutputFromArtifactsForTextAnnotationAndSpeakerEmbedAndVideoFaceSwap(t *testing.T) {
	t.Run("text_annotate_present", func(t *testing.T) {
		job := &runtimev1.ScenarioJob{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE,
			TextAnnotation: &runtimev1.TextAnnotationResult{
				Documents: []*runtimev1.TextAnnotationDocument{{
					Text:     "Hi",
					Language: "en",
					Tokens: []*runtimev1.TextAnnotationToken{{
						Text:         "Hi",
						End:          2,
						PartOfSpeech: "INTJ",
						Dependency:   "ROOT",
					}},
					Sentences: []*runtimev1.TextAnnotationSentence{{EndToken: 1}},
				}},
			},
		}
		output := buildScenarioOutputFromArtifacts(job, nil)
		value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_TextAnnotation)
		if !ok {
			t.Fatalf("expected text_annotation output, got %#v", output.GetOutput())
		}
		if len(value.TextAnnotation.GetDocuments()) != 1 || value.TextAnnotation.GetDocuments()[0].GetText() != "Hi" {
			t.Fatalf("unexpected text annotation output: %#v", value.TextAnnotation)
		}
		if value.TextAnnotation == job.TextAnnotation {
			t.Fatalf("expected cloned text annotation result")
		}
	})

	t.Run("text_annotate_nil_returns_nil", func(t *testing.T) {
		output := buildScenarioOutputFromArtifacts(&runtimev1.ScenarioJob{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE,
		}, nil)
		if output != nil {
			t.Fatalf("expected nil output when text annotation is nil, got %#v", output)
		}
	})

	t.Run("audio_speaker_embed_present", func(t *testing.T) {
		job := &runtimev1.ScenarioJob{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED,
			SpeakerEmbedding: &runtimev1.AudioSpeakerEmbedResult{
				Vector:  &runtimev1.EmbeddingVector{Values: []float64{0.25, -0.75}},
				SpaceId: "speaker-space-1",
			},
		}
		output := buildScenarioOutputFromArtifacts(job, nil)
		value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_AudioSpeakerEmbed)
		if !ok {
			t.Fatalf("expected audio_speaker_embed output, got %#v", output.GetOutput())
		}
		if value.AudioSpeakerEmbed.GetSpaceId() != "speaker-space-1" || len(value.AudioSpeakerEmbed.GetVector().GetValues()) != 2 {
			t.Fatalf("unexpected speaker embedding output: %#v", value.AudioSpeakerEmbed)
		}
		if value.AudioSpeakerEmbed == job.SpeakerEmbedding {
			t.Fatalf("expected cloned speaker embedding result")
		}
	})

	t.Run("audio_speaker_embed_nil_returns_nil", func(t *testing.T) {
		output := buildScenarioOutputFromArtifacts(&runtimev1.ScenarioJob{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED,
		}, nil)
		if output != nil {
			t.Fatalf("expected nil output when speaker embedding is nil, got %#v", output)
		}
	})

	t.Run("video_face_swap_present", func(t *testing.T) {
		job := &runtimev1.ScenarioJob{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP,
			VideoFaceSwapSummary: &runtimev1.VideoFaceSwapSummary{
				TotalFrames:       24,
				TransformedFrames: 20,
				PreservedFrames:   4,
				DurationUs:        1_000_000,
				FrameRate:         24,
				AudioPreserved:    true,
			},
		}
		output := buildScenarioOutputFromArtifacts(job, []*runtimev1.ScenarioArtifact{{ArtifactId: "vfs-art-1"}})
		value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_VideoFaceSwap)
		if !ok {
			t.Fatalf("expected video_face_swap output, got %#v", output.GetOutput())
		}
		if len(value.VideoFaceSwap.GetArtifacts()) != 1 || value.VideoFaceSwap.GetArtifacts()[0].GetArtifactId() != "vfs-art-1" {
			t.Fatalf("unexpected video face swap artifacts: %#v", value.VideoFaceSwap.GetArtifacts())
		}
		if value.VideoFaceSwap.GetSummary().GetTotalFrames() != 24 || value.VideoFaceSwap.GetSummary() == job.VideoFaceSwapSummary {
			t.Fatalf("unexpected video face swap summary: %#v", value.VideoFaceSwap.GetSummary())
		}
	})

	t.Run("video_face_swap_nil_summary_returns_nil", func(t *testing.T) {
		output := buildScenarioOutputFromArtifacts(
			&runtimev1.ScenarioJob{ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP},
			[]*runtimev1.ScenarioArtifact{{ArtifactId: "vfs-art-1"}},
		)
		if output != nil {
			t.Fatalf("expected nil output when video face swap summary is nil, got %#v", output)
		}
	})
}

func TestBuildScenarioOutputFromArtifactsReturnsNilForUnsupportedScenarioTypes(t *testing.T) {
	cases := []struct {
		name         string
		scenarioType runtimev1.ScenarioType
	}{
		{
			name:         "unspecified",
			scenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED,
		},
		{
			name:         "reference_audio",
			scenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			output := buildScenarioOutputFromArtifacts(
				&runtimev1.ScenarioJob{ScenarioType: tc.scenarioType},
				[]*runtimev1.ScenarioArtifact{{ArtifactId: "art-1"}},
			)
			if output != nil {
				t.Fatalf("expected nil output for unsupported scenario type %v, got %#v", tc.scenarioType, output)
			}
		})
	}
}
