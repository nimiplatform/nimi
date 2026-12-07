package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/protobuf/proto"
	"testing"
)

func TestMusicGenerationRejectsRetiredExtensionAndPreservesTypedFields(t *testing.T) {
	spec := &runtimev1.MusicGenerateScenarioSpec{Prompt: "a song", Lyrics: "\nWords\n"}
	err := validateMusicGenerationRequest(spec, []*runtimev1.ScenarioExtension{{Namespace: "nimi.scenario.music_generate.request"}})
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("retired extension=%v", err)
	}
	scoreInput := &runtimev1.MediaInputItem{
		Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE,
		MediaKind:  runtimev1.MediaKind_MEDIA_KIND_SCORE,
		Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "score"}},
		Attributes: &runtimev1.MediaInputAttributes{ScoreFormat: runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_ABC},
	}
	request := &runtimev1.MusicGenerateScenarioSpec{Prompt: spec.Prompt, Lyrics: spec.Lyrics, DurationSeconds: 240, Seed: proto.Uint32(0), Inputs: []*runtimev1.MediaInputItem{scoreInput}, ScoreConditioning: runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_AND_HARMONY}
	result, err := validateLocalAppMusicGenerateJobSpec(request)
	if err != nil || result.GetDurationSeconds() != 240 || result.Seed == nil || result.GetSeed() != 0 || result.GetLyrics() != spec.Lyrics || len(result.GetInputs()) != 1 || result.GetInputs()[0].GetRef().GetArtifactId() != "score" {
		t.Fatalf("typed mapping=%v err=%v", result, err)
	}
	request.Inputs[0].Ref.Source = &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "mutated"}
	if result.GetInputs()[0].GetRef().GetArtifactId() != "score" {
		t.Fatal("mutable caller score retained")
	}
}
