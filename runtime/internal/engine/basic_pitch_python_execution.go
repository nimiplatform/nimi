package engine

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

func validatePythonBasicPitchPlan(plan *capabilitydriver.MusicInvocationPlan) error {
	return validatePythonBasicPitchPlanForPlatform(plan, currentGOOS()+"/"+currentGOARCH())
}

func validatePythonBasicPitchPlanForPlatform(plan *capabilitydriver.MusicInvocationPlan, platform string) error {
	if plan == nil || plan.PythonTranscription() == nil {
		return fmt.Errorf("Python music invocation is missing")
	}
	if platform != "darwin/arm64" {
		return fmt.Errorf("Python Basic Pitch transcription is retired on %s; select the native ONNX Runtime Loadout", platform)
	}
	p := plan.PythonTranscription()
	expectedInterpreter := filepath.Join(p.ProfileRoot, "bin", "python")
	if !plan.IsTranscription() || plan.RecipeID() != capabilitydriver.BasicPitchPythonRecipeID ||
		p.ConsumerID != BasicPitchConsumerID || p.InterpreterPath != expectedInterpreter ||
		p.ScriptPath != filepath.Join(p.ProfileRoot, "basic_pitch_driver.py") ||
		!filepath.IsAbs(p.ProfileRoot) || p.SelectedSourceRecordID == "" ||
		p.ProfileDigest == "" || p.DriverBundleDigest == "" || plan.ProcessKey() == "" ||
		!filepath.IsAbs(plan.TranscriptionSourcePath()) || !filepath.IsAbs(plan.PrimaryStagingOutputPath()) {
		return fmt.Errorf("Python music capture is incomplete")
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.basic-pitch-onnx-note-events
// runPythonBasicPitchProcess executes the preserved macOS arm64 official Python
// 3.12.15 Basic Pitch CPU path (music-basic-pitch-macos-cpu) until Apple
// Silicon real-hardware ORT acceptance completes.
func runPythonBasicPitchProcess(ctx context.Context, plan *capabilitydriver.MusicInvocationPlan) (localexecution.MusicResult, error) {
	if err := validatePythonBasicPitchPlan(plan); err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, err)
	}
	p := plan.PythonTranscription()
	identity, err := ResolvePythonDependencyProfileIdentity(p.ConsumerID, currentGOOS()+"/"+currentGOARCH(), "cpu")
	if err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, err)
	}
	manifest, err := ReadPythonDependencyProfileManifest(p.ProfileRoot)
	if err != nil || manifest.Identity != identity || identity.ProfileDigest != p.ProfileDigest || identity.DriverBundleDigest != p.DriverBundleDigest {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured Basic Pitch profile identity changed"))
	}
	if err := VerifyPythonDependencyProfileStaticContent(p.ProfileRoot, p.ConsumerID, identity); err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, err)
	}
	for _, output := range plan.StagingOutputPaths() {
		if _, err := os.Lstat(output); err == nil {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("Python music output already exists"))
		} else if !os.IsNotExist(err) {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, err)
		}
	}
	facts, err := audiomedia.InspectCanonical(ctx, plan.TranscriptionSourcePath())
	info, r := plan.TranscriptionSourceInfo(), plan.TranscriptionRequest().GetSourceAudio().GetRange()
	if err != nil || facts.SampleRateHz != info.GetSampleRateHz() || uint32(facts.Channels) != info.GetChannels() || facts.FrameCount != r.GetEndFrame()-r.GetStartFrame() {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("Python music canonical source differs from the captured range"))
	}
	outcome, err := runAudioCppProcess(ctx, audioCppProcessSpec{
		executablePath:    p.InterpreterPath,
		workingDir:        p.ProfileRoot,
		pythonProfileRoot: p.ProfileRoot,
		args:              plan.CLIArgs(),
		stagingOutputPath: plan.PrimaryStagingOutputPath(),
		modelBindings:     []capabilitydriver.InvocationExactBinding{plan.ModelBinding()},
	})
	if err != nil {
		cleanupAudioCppStaging(plan.StagingOutputPaths()...)
		return localexecution.MusicResult{}, err
	}
	if err := ctx.Err(); err != nil {
		cleanupAudioCppStaging(plan.StagingOutputPaths()...)
		return localexecution.MusicResult{}, musicContextFailure(err)
	}
	native, err := readAudioCppBoundedFile(plan.PrimaryStagingOutputPath(), 16<<20)
	if err != nil {
		cleanupAudioCppStaging(plan.StagingOutputPaths()...)
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
	}
	output, err := plan.NormalizeTranscription(nil, native)
	if err != nil {
		cleanupAudioCppStaging(plan.StagingOutputPaths()...)
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
	}
	return localexecution.MusicResult{Transcription: output, ComputeMS: outcome.computeMS}, nil
}
