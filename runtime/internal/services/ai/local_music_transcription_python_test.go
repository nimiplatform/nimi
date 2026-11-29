package ai

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestLocalMusicTranscriptionPythonResolvedAssemblyValidation(t *testing.T) {
	root := t.TempDir()
	profileRoot := filepath.Join(root, "python-profile")
	ortRoot := filepath.Join(root, "engines", "onnxruntime", capabilitydriver.BasicPitchONNXRuntimeVersion)
	codecRoot := filepath.Join(root, "dependencies", "media-codec")
	ffmpegRel, ffprobeRel := "bin/ffmpeg", "bin/ffprobe"
	if runtime.GOOS == "windows" {
		ffmpegRel, ffprobeRel = "bin/ffmpeg.exe", "bin/ffprobe.exe"
	}
	ffmpegPath := filepath.Join(codecRoot, filepath.FromSlash(ffmpegRel))
	ffprobePath := filepath.Join(codecRoot, filepath.FromSlash(ffprobeRel))
	ffmpegSHA := strings.Repeat("1", 64)
	ffprobeSHA := strings.Repeat("2", 64)
	stagingDir := filepath.Join(root, "staging")
	sourcePath := filepath.Join(stagingDir, "source.wav")
	modelRel := "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	modelAbs := filepath.Join(root, "models", filepath.FromSlash(modelRel))
	modelSHA := strings.Repeat("a", 64)
	digest := strings.Repeat("b", 64)

	codecDependencySource := localResolvedAssemblyDependencySource{
		DependencyFamily:       capabilitydriver.MediaCodecDependencyFamily,
		DependencyID:           capabilitydriver.MediaCodecDependencyID,
		ConsumerScope:          capabilitydriver.MediaCodecConsumerScope,
		CanonicalRoot:          codecRoot,
		SelectedSourceRecordID: "codec-source",
		Version:                "9.0.2-gyan",
		VerifiedArtifacts:      []string{ffmpegPath, ffprobePath},
		Hashes: map[string]string{
			ffmpegRel:  ffmpegSHA,
			ffprobeRel: ffprobeSHA,
		},
	}

	baseAssembly := func(implID, driverID, dialect, recipeID string, pythonPlan *capabilitydriver.PythonInvocationPlan, ortPlan *capabilitydriver.ONNXRuntimeInvocationPlan) *localResolvedAssembly {
		var depSources []localResolvedAssemblyDependencySource
		if ortPlan != nil {
			depSources = []localResolvedAssemblyDependencySource{codecDependencySource}
		}
		return &localResolvedAssembly{
			Version:            localResolvedAssemblyVersion,
			LoadoutID:          "loadout-basic-pitch-test",
			CapabilityContract: capabilitydriver.MusicTranscribeCapabilityContract,
			RecipeID:           recipeID,
			RecipeRevision:     "1",
			DriverIdentity: localResolvedAssemblyDriverIdentity{
				ImplementationID: implID,
				DriverID:         driverID,
				DriverDialect:    dialect,
			},
			ModelAxes: []localResolvedAssemblyModelAxis{{
				RequirementID:     capabilitydriver.BasicPitchRequirementID,
				RequirementRole:   runtimev1.LocalCapabilityRequirementRole_LOCAL_CAPABILITY_REQUIREMENT_ROLE_MAIN,
				Presence:          runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
				ModelAssetID:      "asset-basic-pitch",
				VerifiedContentID: "sha256:" + modelSHA,
				EntrySHA256:       modelSHA,
				BundleDir:         filepath.Join(root, "models"),
				AbsolutePath:      modelAbs,
				DeclaredFiles:     []string{modelRel},
			}},
			DependencySources: depSources,
			Request: localResolvedAssemblyRequest{
				Kind:    capabilitydriver.MusicTranscribeCapabilityContract,
				Payload: []byte(`{"sourceAudio":{"artifactId":"owned-source"}}`),
			},
			LoadPlan: localResolvedAssemblyLoadPlan{
				Kind: "music-transcription",
				Music: &localResolvedAssemblyMusicPlan{
					ProcessKey:       "proc-key-bp",
					ModelRoot:        filepath.Join(root, "models"),
					SourcePath:       sourcePath,
					SourceInfo:       &runtimev1.LocalAppAudioInfo{SampleRateHz: 22050, Channels: 1, FrameCount: 22050},
					StagingDirectory: stagingDir,
					Python:           pythonPlan,
					ONNXRuntime:      ortPlan,
				},
			},
			ProcessIdentity: localResolvedAssemblyProcessIdentity{
				ProcessKey: "proc-key-bp",
			},
		}
	}

	validPythonPlan := &capabilitydriver.PythonInvocationPlan{
		ConsumerID:             capabilitydriver.BasicPitchConsumerID,
		ProfileRoot:            profileRoot,
		ProfileDigest:          "prof-digest-1",
		DriverBundleDigest:     digest,
		SelectedSourceRecordID: "mac-py-source",
		InterpreterPath:        filepath.Join(profileRoot, "bin", "python"),
		ScriptPath:             filepath.Join(profileRoot, "basic_pitch_driver.py"),
	}
	validORTPlan := &capabilitydriver.ONNXRuntimeInvocationPlan{
		PackageVersion:         capabilitydriver.BasicPitchONNXRuntimeVersion,
		APIVersion:             capabilitydriver.BasicPitchONNXRuntimeAPIVersion,
		ConsumerID:             capabilitydriver.BasicPitchONNXRuntimeConsumerID,
		SelectedSourceRecordID: "ort-source",
		PackageRoot:            ortRoot,
		LibraryPath:            filepath.Join(ortRoot, "onnxruntime.dll"),
		ArchiveSHA256:          digest,
		LibrarySHA256:          digest,
		ModelPath:              modelAbs,
		MediaCodec: &capabilitydriver.MediaCodecInvocationPlan{
			SelectedSourceRecordID: "codec-source",
			CanonicalRoot:          codecRoot,
			Version:                "9.0.2-gyan",
			FFmpegPath:             ffmpegPath,
			FFprobePath:            ffprobePath,
			FFmpegSHA256:           ffmpegSHA,
			FFprobeSHA256:          ffprobeSHA,
		},
	}

	// Active macOS Python Basic Pitch implementation passes validation.
	macPy := baseAssembly(
		capabilitydriver.BasicPitchPythonImplementationID,
		capabilitydriver.BasicPitchPythonDriverID,
		capabilitydriver.BasicPitchPythonDriverDialect,
		capabilitydriver.BasicPitchPythonRecipeID,
		validPythonPlan,
		nil,
	)
	if err := validateLocalResolvedAssembly(macPy); err != nil {
		t.Fatalf("active macOS Python Basic Pitch ResolvedAssembly rejected: %v", err)
	}

	// Active native ORT Basic Pitch implementation passes validation.
	nativeORT := baseAssembly(
		capabilitydriver.BasicPitchImplementationID,
		capabilitydriver.BasicPitchDriverID,
		capabilitydriver.BasicPitchDriverDialect,
		capabilitydriver.BasicPitchRecipeID,
		nil,
		validORTPlan,
	)
	if err := validateLocalResolvedAssembly(nativeORT); err != nil {
		t.Fatalf("active native ORT Basic Pitch ResolvedAssembly rejected: %v", err)
	}

	// Retired pre-cutover Python Basic Pitch identity fails closed.
	retiredPython := baseAssembly(
		capabilitydriver.BasicPitchImplementationID,
		capabilitydriver.BasicPitchPythonDriverID,
		capabilitydriver.BasicPitchPythonDriverDialect,
		capabilitydriver.BasicPitchRecipeID,
		validPythonPlan,
		nil,
	)
	if err := validateLocalResolvedAssembly(retiredPython); err == nil {
		t.Fatal("retired Python Basic Pitch identity was admitted by validateLocalResolvedAssembly")
	}

	// Mixed driver/dialect + substrate combinations must fail closed on both branches.
	for name, mixed := range map[string]*localResolvedAssembly{
		"python-impl-with-ort-driver-and-python-substrate": baseAssembly(
			capabilitydriver.BasicPitchPythonImplementationID,
			capabilitydriver.BasicPitchDriverID,
			capabilitydriver.BasicPitchDriverDialect,
			capabilitydriver.BasicPitchPythonRecipeID,
			validPythonPlan,
			nil,
		),
		"python-impl-with-ort-dialect-and-python-substrate": baseAssembly(
			capabilitydriver.BasicPitchPythonImplementationID,
			capabilitydriver.BasicPitchPythonDriverID,
			capabilitydriver.BasicPitchDriverDialect,
			capabilitydriver.BasicPitchPythonRecipeID,
			validPythonPlan,
			nil,
		),
		"ort-impl-with-ort-driver-and-python-substrate": baseAssembly(
			capabilitydriver.BasicPitchImplementationID,
			capabilitydriver.BasicPitchDriverID,
			capabilitydriver.BasicPitchDriverDialect,
			capabilitydriver.BasicPitchRecipeID,
			validPythonPlan,
			nil,
		),
		"ort-impl-with-python-driver-and-ort-substrate": baseAssembly(
			capabilitydriver.BasicPitchImplementationID,
			capabilitydriver.BasicPitchPythonDriverID,
			capabilitydriver.BasicPitchPythonDriverDialect,
			capabilitydriver.BasicPitchRecipeID,
			nil,
			validORTPlan,
		),
		"ort-impl-with-python-dialect-and-ort-substrate": baseAssembly(
			capabilitydriver.BasicPitchImplementationID,
			capabilitydriver.BasicPitchDriverID,
			capabilitydriver.BasicPitchPythonDriverDialect,
			capabilitydriver.BasicPitchRecipeID,
			nil,
			validORTPlan,
		),
		"both-ort-and-python-substrates": baseAssembly(
			capabilitydriver.BasicPitchImplementationID,
			capabilitydriver.BasicPitchDriverID,
			capabilitydriver.BasicPitchDriverDialect,
			capabilitydriver.BasicPitchRecipeID,
			validPythonPlan,
			validORTPlan,
		),
	} {
		t.Run(name, func(t *testing.T) {
			if err := validateLocalResolvedAssembly(mixed); err == nil {
				t.Fatalf("mixed Basic Pitch assembly %s was unexpectedly admitted", name)
			}
		})
	}
}
