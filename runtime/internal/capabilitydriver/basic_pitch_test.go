package capabilitydriver

import (
	"math"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/musicscore"
)

func TestBasicPitchNotesUseOneRangeOffsetAndTheSameMIDISequence(t *testing.T) {
	request := &runtimev1.MusicTranscribeScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{{
			Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			MediaKind:  runtimev1.MediaKind_MEDIA_KIND_AUDIO,
			Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "source"}},
			Attributes: &runtimev1.MediaInputAttributes{AudioRange: &runtimev1.AudioFrameRange{StartFrame: 64000, EndFrame: 192000}},
		}},
		RequestedParts:   []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS},
		RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI, runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE},
	}
	info := &runtimev1.LocalAppAudioInfo{SampleRateHz: 32000, Channels: 1, FrameCount: 256000, DurationMs: 8000}
	output, err := normalizeBasicPitchNotes(request, info, []byte(`{"version":1,"notes":[{"start":0.1204,"end":0.5608,"pitch":60},{"start":0.4,"end":0.9,"pitch":64}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if output.Completeness != runtimev1.MusicTranscriptionCompleteness_MUSIC_TRANSCRIPTION_COMPLETENESS_UNKNOWN || len(output.Scores) != 1 {
		t.Fatal("unsupported completeness or missing score")
	}
	timeline, err := musicscore.ParseTimeline(output.TimelineJSON)
	if err != nil {
		t.Fatal(err)
	}
	notes, err := musicscore.ParseNoteMIDI(output.Scores[0].Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(timeline.Events) != 2 || len(notes) != 2 || timeline.Events[0].StartFrame != 67853 {
		t.Fatal("original source offset was not applied once", timeline.Events)
	}
	for _, note := range notes {
		matched := false
		for _, event := range timeline.Events {
			if *event.MIDIPitch != note.Pitch {
				continue
			}
			sourceStart := MusicTranscribeSourceInput(request).GetAttributes().GetAudioRange().GetStartFrame()
			start := float64(event.StartFrame-sourceStart) / 32000
			end := float64(*event.EndFrame-sourceStart) / 32000
			if math.Abs(start-float64(note.StartTick)/1000) <= 0.001 && math.Abs(end-float64(note.EndTick)/1000) <= 0.001 {
				matched = true
				break
			}
		}
		if !matched {
			t.Fatal("MIDI and timeline note sequence differs")
		}
	}
	for _, bad := range []string{`{"version":1,"notes":[{"end":1,"pitch":60}]}`, `{"version":1,"notes":[{"start":0,"end":5,"pitch":60}]}`, `{"version":1,"notes":[{"start":0,"end":1,"pitch":60,"confidence":1}]}`} {
		if _, err := normalizeBasicPitchNotes(request, info, []byte(bad)); err == nil {
			t.Fatal("missing/out-of-range/invented note facts accepted")
		}
	}
	if _, err := normalizeBasicPitchNotes(request, info, []byte(`{"version":1,"notes":[]}`)); err != nil {
		t.Fatal("real empty prediction cannot be represented", err)
	}
}

func TestBasicPitchInvocationCapturesNativeONNXRuntimePackage(t *testing.T) {
	root := t.TempDir()
	ortRoot := filepath.Join(root, "onnxruntime", "1.31.0")
	const (
		testContentID = "sha256:24b5e2a22dbb7575cb3cdd999ac96f24eb5cac6a38df6fc32446fe3a5c96763a"
		testModelRel  = "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	)
	archiveSHA := strings.Repeat("a", 64)
	libSHA := strings.Repeat("c", 64)
	ffmpegSHA := strings.Repeat("1", 64)
	ffprobeSHA := strings.Repeat("2", 64)
	codecRoot := filepath.Join(root, "media-codec")
	input := MusicTranscriptionInvocationInput{
		LoadoutID: "basic-pitch-test", RecipeID: BasicPitchRecipeID,
		ExactBindings: []InvocationExactBinding{{RequirementID: BasicPitchRequirementID, VerifiedContentID: testContentID, EntrySHA256: strings.Repeat("b", 64),
			BundleDir: root, AbsolutePath: filepath.Join(root, filepath.FromSlash(testModelRel)), DeclaredFiles: []string{"LICENSE", "NOTICE", testModelRel}}},
		DependencySources: []InvocationExactDependencySource{
			{
				DependencyFamily: BasicPitchONNXRuntimeDependencyFamily, DependencyID: BasicPitchONNXRuntimeDependencyID, ConsumerScope: BasicPitchONNXRuntimeConsumerID,
				CanonicalRoot: ortRoot, SelectedSourceRecordID: "exact-ort-source", Version: BasicPitchONNXRuntimeSelectedVersion,
				Hashes: map[string]string{"archive_sha256": archiveSHA, "library_sha256": libSHA},
			},
			{
				DependencyFamily: MediaCodecDependencyFamily, DependencyID: MediaCodecDependencyID, ConsumerScope: MediaCodecConsumerScope,
				CanonicalRoot: codecRoot, SelectedSourceRecordID: "exact-codec-source", Version: "9.0.2-gyan",
				VerifiedArtifacts: []string{filepath.Join(codecRoot, "bin", "ffmpeg.exe"), filepath.Join(codecRoot, "bin", "ffprobe.exe")},
				Hashes:            map[string]string{"bin/ffmpeg.exe": ffmpegSHA, "bin/ffprobe.exe": ffprobeSHA},
			},
		},
		Request: &runtimev1.MusicTranscribeScenarioSpec{
			Inputs: []*runtimev1.MediaInputItem{{
				Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
				MediaKind: runtimev1.MediaKind_MEDIA_KIND_AUDIO,
				Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "owned-source"}},
			}},
			RequestedParts:   []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS},
			RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI, runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE}},
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 22050, Channels: 1, FrameCount: 220500}, StagingDir: root, SourcePath: filepath.Join(root, "source.wav"),
	}
	plan, err := (BasicPitchDriver{}).PlanMusicTranscriptionInvocation(input)
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		if err == nil {
			t.Fatal("unadmitted execution host accepted")
		}
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	libPath, err := basicPitchORTLibraryPath(ortRoot, platform)
	if err != nil || plan.ONNXRuntimeTranscription() == nil || plan.ONNXRuntimeTranscription().LibraryPath != libPath {
		t.Fatal("native ONNX Runtime package capture is incorrect", plan.ONNXRuntimeTranscription(), err)
	}
	gotCodec := plan.ONNXRuntimeTranscription().MediaCodec
	if gotCodec == nil || gotCodec.FFmpegPath != filepath.Join(codecRoot, "bin", "ffmpeg.exe") || gotCodec.FFprobePath != filepath.Join(codecRoot, "bin", "ffprobe.exe") || gotCodec.FFmpegSHA256 != ffmpegSHA || gotCodec.FFprobeSHA256 != ffprobeSHA {
		t.Fatalf("captured media codec plan is incorrect: %+v", gotCodec)
	}
	if plan.AudioCppPackageID() != "" || plan.CUDA13DependencyID() != "" || MusicTranscribeSourceInput(plan.TranscriptionRequest()).GetAttributes().GetAudioRange().GetEndFrame() != input.SourceInfo.FrameCount {
		t.Fatal("CPU transcription substrate or source capture changed")
	}
	input.DependencySources[0].Hashes["library_sha256"] = strings.Repeat("d", 64)
	changed, err := (BasicPitchDriver{}).PlanMusicTranscriptionInvocation(input)
	if err != nil || changed.ProcessKey() == plan.ProcessKey() || plan.ONNXRuntimeTranscription().LibrarySHA256 != libSHA {
		t.Fatal("ONNX Runtime package identity was not captured immutably", err)
	}
	// Missing media-codec must fail closed.
	noCodec := input
	noCodec.DependencySources = input.DependencySources[:1]
	if _, err := (BasicPitchDriver{}).PlanMusicTranscriptionInvocation(noCodec); err == nil {
		t.Fatal("missing media-codec was erroneously accepted by native ORT BasicPitchDriver")
	}
	// Reject legacy Python dependency sources without fallback.
	input.DependencySources = []InvocationExactDependencySource{{
		DependencyFamily: "python.package-set", ConsumerScope: "unsupported.python",
		CanonicalRoot: ortRoot, SelectedSourceRecordID: "legacy-python", Version: "prof",
		Hashes: map[string]string{"profile_digest": "prof", "driver_bundle_sha256": archiveSHA},
	}}
	if _, err := (BasicPitchDriver{}).PlanMusicTranscriptionInvocation(input); err == nil {
		t.Fatal("legacy Python profile was erroneously accepted by native ORT BasicPitchDriver")
	}
}

func TestBasicPitchORTLibraryPathsArePlatformBound(t *testing.T) {
	root := t.TempDir()
	for platform, name := range map[string]string{"windows/amd64": "onnxruntime.dll", "darwin/arm64": "libonnxruntime.1.31.0.dylib"} {
		path, err := basicPitchORTLibraryPath(root, platform)
		if err != nil || path != filepath.Join(root, name) {
			t.Fatalf("%s library: %q %v", platform, path, err)
		}
	}
	if _, err := basicPitchORTLibraryPath(root, "darwin/amd64"); err == nil {
		t.Fatal("Intel Mac library admitted")
	}
}

func TestBasicPitchProfileHasOnlyImplementedOutputAndHostCombinations(t *testing.T) {
	d := BasicPitchDriver{}
	for _, path := range []string{"LICENSE", "NOTICE"} {
		if d.ModelAssetFormatProbeBytes(ModelAssetFormatProbeInput{RelativePath: path}) < 4 {
			t.Fatal("rights file violates the shared positive probe budget")
		}
	}
	for _, platform := range []string{"windows/amd64", "darwin/arm64"} {
		requirements, reason := d.ProjectRecipeForHost(BasicPitchRecipeID, nil, nil, platform)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 || requirements[0].GetRequirementId() != BasicPitchRequirementID {
			t.Fatalf("supported host %s lost its exact model requirement: %v", platform, reason)
		}
	}
	for _, platform := range []string{"darwin/amd64", "windows/arm64", "linux/arm64", "linux/amd64"} {
		if _, reason := d.ProjectRecipeForHost(BasicPitchRecipeID, nil, nil, platform); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
			t.Fatalf("unsupported or unverified host %s admitted", platform)
		}
	}
	prof, _, profReason := d.ProjectCapabilityProfile(ProfileContext{CapabilityContract: MusicTranscribeCapabilityContract, RecipeID: BasicPitchRecipeID})
	if profReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || prof == nil || prof.Music == nil ||
		len(prof.Music.TranscriptionParts) != 1 || prof.Music.TranscriptionParts[0] != runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS ||
		len(prof.Music.TranscriptionOutputFormats) != 2 || !prof.Music.SupportsRange || prof.Music.MaxDurationSeconds == nil || *prof.Music.MaxDurationSeconds != 600 {
		t.Fatalf("unexpected Basic Pitch typed Music profile: %+v reason=%v", prof, profReason)
	}
	for _, part := range []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_LEAD_SHEET, runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_FULL_ARRANGEMENT} {
		root := t.TempDir()
		_, err := d.PlanMusicTranscriptionInvocation(MusicTranscriptionInvocationInput{RecipeID: BasicPitchRecipeID,
			ExactBindings: []InvocationExactBinding{{RequirementID: BasicPitchRequirementID, VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("a", 64), BundleDir: root, AbsolutePath: filepath.Join(root, "custom_pitch.onnx"), DeclaredFiles: []string{"LICENSE", "custom_pitch.onnx"}}},
			Request: &runtimev1.MusicTranscribeScenarioSpec{
				Inputs: []*runtimev1.MediaInputItem{{
					Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
					MediaKind: runtimev1.MediaKind_MEDIA_KIND_AUDIO,
					Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "source"}},
				}},
				RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI},
				RequestedParts:   []runtimev1.MusicTranscriptionPart{part},
			}})
		if err == nil || !strings.Contains(err.Error(), "only note-events MIDI and timeline") {
			t.Fatal("unsupported part did not receive the exact unsupported-composition failure")
		}
	}
}
