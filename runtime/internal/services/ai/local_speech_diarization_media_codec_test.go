package ai

import (
	"context"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

func TestDiarizedWhisperV2MediaCodecResolvedAssemblyRoundTripAndTamperRejection(t *testing.T) {
	root := t.TempDir()
	hash := strings.Repeat("a", 64)
	ffmpegSHA := strings.Repeat("1", 64)
	ffprobeSHA := strings.Repeat("2", 64)
	codecRoot := filepath.Join(root, "media-codec")
	ffmpegRel, ffprobeRel := "bin/ffmpeg", "bin/ffprobe"
	if runtime.GOOS == "windows" {
		ffmpegRel, ffprobeRel = "bin/ffmpeg.exe", "bin/ffprobe.exe"
	}

	driver := capabilitydriver.FasterWhisperSherpaDriver{}
	reqs, reason := driver.ProjectRecipe(capabilitydriver.FasterWhisperSherpaRecipeID, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 4 {
		t.Fatalf("ProjectRecipe: %v (%d)", reason, len(reqs))
	}
	var exactBindings []localexecution.ExactBinding
	for _, req := range reqs {
		absPath := filepath.Join(root, "models", req.GetRequirementId()+".bin")
		exactBindings = append(exactBindings, localexecution.ExactBinding{
			RequirementID:     req.GetRequirementId(),
			RequirementRole:   req.GetRole(),
			ModelAssetID:      "asset-" + req.GetRequirementId(),
			AbsolutePath:      absPath,
			BundleDir:         filepath.Dir(absPath),
			DeclaredFiles:     []string{filepath.Base(absPath)},
			VerifiedContentID: "sha256:" + hash,
			EntrySHA256:       hash,
		})
	}
	selected := &localexecution.SelectedLocalExecution{
		LoadoutID:          "loadout-diarized-v2",
		DisplayName:        "Diarized Faster Whisper v2",
		RecipeID:           capabilitydriver.FasterWhisperSherpaRecipeID,
		RecipeRevision:     "1",
		CapabilityContract: capabilitydriver.AudioTranscribeContract,
		Configured:         true,
		DriverIdentity: &runtimev1.CapabilityImplementationIdentity{
			ImplementationId: capabilitydriver.FasterWhisperSherpaImplementationID,
			DriverId:         capabilitydriver.FasterWhisperSherpaDriverID,
			DriverDialect:    capabilitydriver.FasterWhisperSherpaDriverDialect,
		},
		Requirements:  reqs,
		ExactBindings: exactBindings,
		ExactDependencySources: []localexecution.ExactDependencySource{
			{
				DependencyFamily:       "python.package-set",
				DependencyID:           "python.package-set.speech-faster-whisper-cpu",
				ConsumerScope:          capabilitydriver.FasterWhisperCPUConsumerID,
				SelectedSourceRecordID: "whisper-cpu-rec",
				CanonicalRoot:          filepath.Join(root, "whisper-cpu"),
				Version:                hash,
				Hashes:                 map[string]string{"profile_digest": hash, "driver_bundle_sha256": hash},
			},
			{
				DependencyFamily:       capabilitydriver.SherpaPackageDependencyFamily,
				DependencyID:           capabilitydriver.SherpaPackageDependencyID,
				ConsumerScope:          capabilitydriver.SherpaWhisperDiarizationConsumerID,
				SelectedSourceRecordID: "sherpa-rec",
				CanonicalRoot:          filepath.Join(root, "sherpa"),
				Version:                "release-1.13.8+ort-1.31.0",
				Hashes:                 map[string]string{"archive_sha256": hash, "ort_archive_sha256": hash, "package_digest": hash},
			},
			{
				DependencyFamily:       capabilitydriver.MediaCodecDependencyFamily,
				DependencyID:           capabilitydriver.MediaCodecDependencyID,
				ConsumerScope:          capabilitydriver.MediaCodecConsumerScope,
				SelectedSourceRecordID: "codec-rec",
				CanonicalRoot:          codecRoot,
				Version:                "9.0.2-gyan",
				VerifiedArtifacts:      []string{filepath.Join(codecRoot, filepath.FromSlash(ffmpegRel)), filepath.Join(codecRoot, filepath.FromSlash(ffprobeRel))},
				Hashes:                 map[string]string{ffmpegRel: ffmpegSHA, ffprobeRel: ffprobeSHA},
			},
		},
	}

	req := &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/3gpp"}
	plan, err := driver.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
		DependencySources: invocationExactDependencySources(selected.ExactDependencySources),
		ExactBindings:     projectInvocationExactBindings(selected.ExactBindings),
		Request:           req,
		AudioBytes:        []byte("fixture-3gp-audio"),
		MIMEType:          "audio/3gpp",
	})
	if err != nil {
		t.Fatalf("PlanSpeechTranscribeInvocation: %v", err)
	}
	assembly, err := localResolvedAssemblyForSpeech(selected, nil, plan, nil)
	if err != nil {
		t.Fatalf("localResolvedAssemblyForSpeech: %v", err)
	}
	stagedInputs := buildLocalSpeechPendingInputs(nil, plan, nil)
	assembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	if assembly.LoadPlan.Speech == nil || assembly.LoadPlan.Speech.MediaCodec == nil ||
		assembly.LoadPlan.Speech.MediaCodec.FFmpegSHA256 != ffmpegSHA ||
		assembly.LoadPlan.Speech.MediaCodec.FFprobeSHA256 != ffprobeSHA {
		t.Fatalf("diarized v2 assembly did not capture MediaCodec: %+v", assembly.LoadPlan.Speech)
	}

	svc := &Service{capabilityDrivers: capabilitydriver.NewProductionRegistry()}
	rebuilt, err := svc.localSpeechEffectiveInputsFromResolvedAssembly(context.Background(), "", assembly, stagedInputs)
	if err != nil {
		t.Fatalf("localSpeechEffectiveInputsFromResolvedAssembly: %v", err)
	}
	withCodec, ok := rebuilt.transcribePlan.(interface {
		MediaCodec() *capabilitydriver.MediaCodecInvocationPlan
	})
	if !ok || !reflect.DeepEqual(withCodec.MediaCodec(), plan.MediaCodec()) {
		t.Fatalf("rehydrated diarized speech MediaCodec drifted: got=%+v want=%+v", withCodec.MediaCodec(), plan.MediaCodec())
	}

	// Tampering with MediaCodec SHA-256 must fail closed on rehydration.
	tampered, err := cloneLocalResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	tampered.LoadPlan.Speech.MediaCodec.FFmpegSHA256 = strings.Repeat("9", 64)
	if _, err := svc.localSpeechEffectiveInputsFromResolvedAssembly(context.Background(), "", tampered, stagedInputs); err == nil {
		t.Fatal("tampered diarized v2 MediaCodec was accepted during rehydration")
	}

	// Missing MediaCodec on v2 diarized Whisper must fail closed.
	missing, err := cloneLocalResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	missing.LoadPlan.Speech.MediaCodec = nil
	if err := validateLocalResolvedAssembly(missing); err == nil {
		t.Fatal("diarized v2 assembly without MediaCodec was accepted")
	}
}
