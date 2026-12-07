package capabilitydriver

import (
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func nativeAudioCppPackageForTest(root string) AudioCppRuntimePackageInput {
	return AudioCppRuntimePackageInput{AudioCppVersion: AudioCppMusicPackageVersion, AudioCppPackageID: AudioCppWindowsCUDA13PackageID,
		AudioCppSelectedSourceRecordID: "package-source", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli.exe"),
		CUDA13DependencyID: AudioCppCUDA13RuntimeDependencyID, CUDA13SelectedSourceRecordID: "cuda-source", CUDA13Root: root}
}

func TestDemucsOwnedInputKeepsItsBoundAndRejectsUnsupportedStems(t *testing.T) {
	root := t.TempDir()
	input := AudioSeparateInvocationInput{
		ExactBindings: []InvocationExactBinding{{RequirementID: DemucsModelRequirementID, ModelAssetID: "demucs", AbsolutePath: filepath.Join(root, "model.th"),
			VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("a", 64)}},
		Request:    &runtimev1.AudioSeparateScenarioSpec{Inputs: []*runtimev1.MediaInputItem{{Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, MediaKind: runtimev1.MediaKind_MEDIA_KIND_AUDIO, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "owned"}}}}},
		SourcePath: filepath.Join(root, "source.wav"), StagingDir: root,
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 44100, Channels: 2, FrameCount: 300 * 44100},
	}
	plan, err := (DemucsDriver{}).PlanAudioSeparateInvocation(input)
	if err != nil || plan.IsNative() || plan.SourceInfo().GetFrameCount() != 300*44100 {
		t.Fatalf("full supported CPU input rejected: %v", err)
	}
	input.SourceInfo.FrameCount++
	if _, err := (DemucsDriver{}).PlanAudioSeparateInvocation(input); err == nil {
		t.Fatal("more than 300 seconds was admitted")
	}
	input.SourceInfo.FrameCount--
	input.Request.IncludeInstrumentParts = true
	if _, err := (DemucsDriver{}).PlanAudioSeparateInvocation(input); err == nil {
		t.Fatal("unsupported instrument stems were silently ignored")
	}
}

func argValue(args []string, key string) (string, bool) {
	for index := 0; index+1 < len(args); index++ {
		if args[index] == key {
			return args[index+1], true
		}
	}
	return "", false
}

func TestHTDemucsPlanRequestsCanonicalFloatStemsFromStereoSource(t *testing.T) {
	root := t.TempDir()
	input := AudioSeparateInvocationInput{
		ExactBindings: []InvocationExactBinding{{RequirementID: HTDemucsModelRequirementID, VerifiedContentID: "sha256:7777777777777777777777777777777777777777777777777777777777777777",
			AbsolutePath: filepath.Join(root, "htdemucs-q8_0.gguf"), DeclaredFiles: []string{"htdemucs-q8_0.gguf"}}},
		Package: nativeAudioCppPackageForTest(root), Request: &runtimev1.AudioSeparateScenarioSpec{IncludeInstrumentParts: true},
		SourcePath: filepath.Join(root, "source.wav"), StagingDir: root,
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 44100, Channels: 2, FrameCount: 1102511, DurationMs: 25000},
	}
	plan, err := (HTDemucsAudioCppDriver{}).PlanAudioSeparateInvocation(input)
	if err != nil {
		t.Fatal(err)
	}
	args := plan.NativeCLIArgs()
	if format, ok := argValue(args, "--out-format"); !ok || format != "float32" {
		t.Fatalf("HTDemucs stems would not be canonical float32: %v", args)
	}
	if out, _ := argValue(args, "--out-dir"); out != filepath.Join(root, "stems") || !plan.IsNative() || !plan.IncludeInstrumentParts() {
		t.Fatalf("unexpected native separation plan: %v", args)
	}
	if info := plan.SourceInfo(); info.GetFrameCount() != 1102511 || info.GetChannels() != 2 {
		t.Fatalf("plan lost the submitted source facts: %+v", info)
	}
	for _, info := range []*runtimev1.LocalAppAudioInfo{
		{SampleRateHz: 48000, Channels: 2, FrameCount: 48000},
		{SampleRateHz: 44100, Channels: 1, FrameCount: 44100},
		nil,
	} {
		input.SourceInfo = info
		if _, err := (HTDemucsAudioCppDriver{}).PlanAudioSeparateInvocation(input); err == nil {
			t.Fatalf("source outside the native 44100 Hz stereo domain was admitted: %+v", info)
		}
	}
}

func TestVeVo2ProjectsAndPlansOnlyReferenceAudioTargets(t *testing.T) {
	profileSpec, _, reason := (VeVo2AudioCppDriver{}).ProjectCapabilityProfile(ProfileContext{CapabilityContract: VoiceConvertCapabilityContract})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || profileSpec == nil || profileSpec.Speech == nil {
		t.Fatalf("VeVo2 must project typed Speech capability profile: spec=%+v reason=%v", profileSpec, reason)
	}
	if profileSpec.Speech.MinSemitoneShift == nil || *profileSpec.Speech.MinSemitoneShift != -12 ||
		profileSpec.Speech.MaxSemitoneShift == nil || *profileSpec.Speech.MaxSemitoneShift != 12 ||
		profileSpec.Speech.MaxSourceDurationSeconds == nil || *profileSpec.Speech.MaxSourceDurationSeconds != 600 ||
		profileSpec.Speech.MaxReferenceDurationSeconds == nil || *profileSpec.Speech.MaxReferenceDurationSeconds != 600 ||
		!profileSpec.Speech.SupportsSemitoneShift ||
		!profileSpec.Speech.SupportsRange {
		t.Fatalf("VeVo2 typed Speech profile mismatch: %+v", profileSpec.Speech)
	}
	if len(profileSpec.InputRoles) != 2 || profileSpec.InputRoles[1].Role != MediaInputRoleReference {
		t.Fatalf("VeVo2 must project only its implemented reference-audio carrier: %+v", profileSpec.InputRoles)
	}
	root := t.TempDir()
	reference := &runtimev1.MediaInputItem{
		Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		MediaKind:  runtimev1.MediaKind_MEDIA_KIND_AUDIO,
		Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "target-artifact"}},
		Attributes: &runtimev1.MediaInputAttributes{AudioRange: &runtimev1.AudioFrameRange{StartFrame: 88200, EndFrame: 352800}},
	}
	input := VoiceConvertInvocationInput{LoadoutID: "loadout", RecipeID: VeVo2RecipeID, Package: nativeAudioCppPackageForTest(root),
		ExactBindings: []InvocationExactBinding{{RequirementID: VeVo2RequirementID, VerifiedContentID: "sha256:8888888888888888888888888888888888888888888888888888888888888888",
			AbsolutePath: filepath.Join(root, "vevo2-q8_0.gguf"), DeclaredFiles: []string{"vevo2-q8_0.gguf"}}},
		Request: &runtimev1.AudioVoiceConvertScenarioSpec{
			SourceKind: runtimev1.VoiceConvertSourceKind_VOICE_CONVERT_SOURCE_KIND_SINGING,
			Inputs: []*runtimev1.MediaInputItem{
				{
					Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
					MediaKind:  runtimev1.MediaKind_MEDIA_KIND_AUDIO,
					Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "source-artifact"}},
					Attributes: &runtimev1.MediaInputAttributes{AudioRange: &runtimev1.AudioFrameRange{StartFrame: 1323000, EndFrame: 1764000}},
				},
				reference,
			},
		},
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 44100, Channels: 2, FrameCount: 8450000},
		TargetInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 44100, Channels: 1, FrameCount: 335865},
		SourcePath: filepath.Join(root, "source.wav"), TargetPath: filepath.Join(root, "target.wav"), StagingDir: root}
	plan, err := (VeVo2AudioCppDriver{}).PlanVoiceConvertInvocation(input)
	if err != nil {
		t.Fatal(err)
	}
	args := plan.CLIArgs()
	for key, want := range map[string]string{"--task-route": "style_preserved_svc", "--target-voice": filepath.Join(root, "target.wav"),
		"--source-audio": filepath.Join(root, "source.wav"), "--out-format": "float32", "--backend": "cuda"} {
		if got, ok := argValue(args, key); !ok || got != want {
			t.Fatalf("%s = %q, want %q in %v", key, got, want, args)
		}
	}
	pitch := map[string]bool{}
	for index := 0; index+1 < len(args); index++ {
		if args[index] == "--request-option" {
			pitch[args[index+1]] = true
		}
	}
	if !pitch["use_pitch_shift=false"] || !pitch["source_shift_steps=0"] || !pitch["audio_chunk_duration_sec=20"] || !pitch["cross_fade_duration_sec=0.25"] {
		t.Fatalf("absent semitone shift must disable automatic pitch migration and keep native chunking: %v", args)
	}
	if got := VoiceConvertReferenceInput(plan.VoiceConvertRequest()).GetAttributes().GetAudioRange(); got.GetStartFrame() != 88200 || got.GetEndFrame() != 352800 {
		t.Fatalf("captured request lost the target reference range: %+v", got)
	}
	input.Request.Inputs = input.Request.Inputs[:1]
	for _, target := range []*runtimev1.VoiceConvertTargetVoice{
		{Target: &runtimev1.VoiceConvertTargetVoice_PresetVoiceId{PresetVoiceId: "preset"}},
		{Target: &runtimev1.VoiceConvertTargetVoice_VoiceAssetId{VoiceAssetId: "voice"}},
	} {
		input.Request.TargetVoice = target
		if _, err := (VeVo2AudioCppDriver{}).PlanVoiceConvertInvocation(input); err == nil {
			t.Fatalf("unimplemented target carrier was admitted: %+v", target)
		}
	}
}
