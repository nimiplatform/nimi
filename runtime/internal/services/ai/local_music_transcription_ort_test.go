package ai

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

func TestLocalMusicTranscriptionNativeORTResolvedAssemblyRoundTrip(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := engine.ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("ONNX Runtime native package not admitted on %s: %v", platform, err)
	}
	root := t.TempDir()
	ortRoot := filepath.Join(root, "engines", "onnxruntime", engine.ONNXRuntimePackageVersion)
	modelBundle := filepath.Join(root, "models", "basic-pitch")
	modelRel := "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	modelAbs := filepath.Join(modelBundle, filepath.FromSlash(modelRel))
	modelSHA := strings.Repeat("a", 64)
	stagingDir := filepath.Join(root, "staging")
	sourcePath := filepath.Join(stagingDir, "source.wav")

	codecRoot := filepath.Join(root, "dependencies", "media-codec")
	ffmpegRel, ffprobeRel := "bin/ffmpeg", "bin/ffprobe"
	if runtime.GOOS == "windows" {
		ffmpegRel, ffprobeRel = "bin/ffmpeg.exe", "bin/ffprobe.exe"
	}
	ffmpegSHA := strings.Repeat("1", 64)
	ffprobeSHA := strings.Repeat("2", 64)
	selected := &localexecution.SelectedLocalExecution{
		LoadoutID:          "loadout-basic-pitch-ort",
		DisplayName:        "Basic Pitch Native ORT",
		RecipeID:           capabilitydriver.BasicPitchRecipeID,
		RecipeRevision:     "2026-11-29",
		CapabilityContract: capabilitydriver.MusicTranscribeCapabilityContract,
		Configured:         true,
		DriverIdentity: &runtimev1.CapabilityImplementationIdentity{
			ImplementationId: capabilitydriver.BasicPitchImplementationID,
			DriverId:         capabilitydriver.BasicPitchDriverID,
			DriverDialect:    capabilitydriver.BasicPitchDriverDialect,
		},
		Requirements: []*capabilitydriver.LocalCapabilityRequirement{{
			RequirementId: capabilitydriver.BasicPitchRequirementID,
			Role:          capabilitydriver.LocalCapabilityRequirementRoleMain,
			Presence:      runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		}},
		ExactBindings: []localexecution.ExactBinding{{
			ModelAssetID:      "asset-basic-pitch",
			RequirementID:     capabilitydriver.BasicPitchRequirementID,
			RequirementRole:   capabilitydriver.LocalCapabilityRequirementRoleMain,
			VerifiedContentID: "sha256:" + modelSHA,
			EntrySHA256:       modelSHA,
			BundleDir:         modelBundle,
			AbsolutePath:      modelAbs,
			DeclaredFiles:     []string{modelRel},
		}},
		ExactDependencySources: []localexecution.ExactDependencySource{
			{
				DependencyFamily:       capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
				DependencyID:           capabilitydriver.BasicPitchONNXRuntimeDependencyID,
				ConsumerScope:          capabilitydriver.BasicPitchONNXRuntimeConsumerID,
				CanonicalRoot:          ortRoot,
				SelectedSourceRecordID: "ort-selected-record",
				Version:                engine.ONNXRuntimeSelectedSourceVersion,
				Hashes: map[string]string{
					"archive_sha256": identity.ArchiveSHA256,
					"library_sha256": identity.ExpectedFileSHA256[identity.LibraryName],
				},
			},
			{
				DependencyFamily:       capabilitydriver.MediaCodecDependencyFamily,
				DependencyID:           capabilitydriver.MediaCodecDependencyID,
				ConsumerScope:          capabilitydriver.MediaCodecConsumerScope,
				CanonicalRoot:          codecRoot,
				SelectedSourceRecordID: "codec-selected-record",
				Version:                "9.0.2-gyan",
				VerifiedArtifacts:      []string{filepath.Join(codecRoot, filepath.FromSlash(ffmpegRel)), filepath.Join(codecRoot, filepath.FromSlash(ffprobeRel))},
				Hashes: map[string]string{
					ffmpegRel:  ffmpegSHA,
					ffprobeRel: ffprobeSHA,
				},
			},
		},
	}

	req := &runtimev1.MusicTranscribeScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{{
			Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			MediaKind:  runtimev1.MediaKind_MEDIA_KIND_AUDIO,
			Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "owned-source"}},
			Attributes: &runtimev1.MediaInputAttributes{AudioRange: &runtimev1.AudioFrameRange{StartFrame: 0, EndFrame: 44100}},
		}},
		RequestedParts: []runtimev1.MusicTranscriptionPart{
			runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS,
		},
		RequestedFormats: []runtimev1.MusicTranscriptionFormat{
			runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI,
			runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE,
		},
	}
	sourceInfo := &runtimev1.LocalAppAudioInfo{
		SampleRateHz: 44100,
		Channels:     2,
		FrameCount:   44100,
		DurationMs:   1000,
	}

	driver := capabilitydriver.BasicPitchDriver{}
	plan, err := driver.PlanMusicTranscriptionInvocation(capabilitydriver.MusicTranscriptionInvocationInput{
		LoadoutID:         selected.LoadoutID,
		RecipeID:          selected.RecipeID,
		ExactBindings:     projectInvocationExactBindings(selected.ExactBindings),
		DependencySources: invocationExactDependencySources(selected.ExactDependencySources),
		Request:           req,
		SourceInfo:        sourceInfo,
		SourcePath:        sourcePath,
		StagingDir:        stagingDir,
	})
	if err != nil {
		t.Fatalf("PlanMusicTranscriptionInvocation: %v", err)
	}
	if plan.ONNXRuntimeTranscription() == nil {
		t.Fatal("missing native ORT plan")
	}

	assembly, err := localResolvedAssemblyForMusicTranscription(selected, plan)
	if err != nil {
		t.Fatalf("localResolvedAssemblyForMusicTranscription: %v", err)
	}
	if assembly.LoadPlan.Music == nil || assembly.LoadPlan.Music.ONNXRuntime == nil {
		t.Fatalf("resolved assembly missing ONNXRuntime plan: %+v", assembly.LoadPlan.Music)
	}

	registry := capabilitydriver.NewProductionRegistry()
	svc := &Service{capabilityDrivers: registry}
	rebuilt, err := svc.localMusicTranscriptionFromResolvedAssembly(assembly)
	if err != nil {
		t.Fatalf("localMusicTranscriptionFromResolvedAssembly: %v", err)
	}
	if rebuilt.plan == nil || rebuilt.plan.ONNXRuntimeTranscription() == nil {
		t.Fatalf("rebuilt plan missing ONNXRuntime transcription details")
	}
	gotORT := rebuilt.plan.ONNXRuntimeTranscription()
	wantORT := plan.ONNXRuntimeTranscription()
	if gotORT.PackageRoot != wantORT.PackageRoot ||
		gotORT.LibraryPath != wantORT.LibraryPath ||
		gotORT.LibrarySHA256 != wantORT.LibrarySHA256 ||
		gotORT.ArchiveSHA256 != wantORT.ArchiveSHA256 ||
		gotORT.ModelPath != wantORT.ModelPath ||
		gotORT.MediaCodec == nil ||
		gotORT.MediaCodec.FFmpegSHA256 != ffmpegSHA ||
		gotORT.MediaCodec.FFprobeSHA256 != ffprobeSHA ||
		rebuilt.plan.ProcessKey() != plan.ProcessKey() {
		t.Fatalf("rebuilt ORT plan drifted: got=%+v want=%+v", gotORT, wantORT)
	}

	// Tampering with the captured MediaCodec SHA-256 must fail closed on rehydration.
	tamperedCodec, err := cloneLocalResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	tamperedCodec.LoadPlan.Music.ONNXRuntime.MediaCodec.FFmpegSHA256 = strings.Repeat("9", 64)
	if _, err := svc.localMusicTranscriptionFromResolvedAssembly(tamperedCodec); err == nil {
		t.Fatal("tampered MediaCodec resolved assembly was accepted during rehydration")
	}

	// Tampering with the captured ONNXRuntime library SHA-256 must fail closed on rehydration.
	assembly.LoadPlan.Music.ONNXRuntime.LibrarySHA256 = strings.Repeat("0", 64)
	if _, err := svc.localMusicTranscriptionFromResolvedAssembly(assembly); err == nil {
		t.Fatal("tampered ONNXRuntime resolved assembly was accepted during rehydration")
	}
}
