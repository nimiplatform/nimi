package ai

import (
	"context"
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func cloneVisionLocateResult(value *runtimev1.VisionLocateResult) *runtimev1.VisionLocateResult {
	if value == nil {
		return nil
	}
	return proto.Clone(value).(*runtimev1.VisionLocateResult)
}

func validateScenarioJobTerminalResults(record *scenarioJobRecord) error {
	job := record.job
	if err := validateFaceAnalysisArtifacts(job); err != nil {
		return err
	}
	if (job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT || job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK) && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED &&
		(record.resolvedAssembly == nil || record.resolvedAssembly.CapabilityContract != scenarioTargetCapability(job.ScenarioType)) {
		return fmt.Errorf("completed face analysis requires matching captured inputs")
	}
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		plan, err := imageAnalysisPlan(record.resolvedAssembly)
		if err != nil {
			return err
		}
		in, ok := findCapturedInputByRoleKindOrdinal(record.resolvedAssembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
		if !ok || in.Width <= 0 || in.Height <= 0 {
			return fmt.Errorf("completed hand observation requires captured source dimensions")
		}
		width, height := uint32(in.Width), uint32(in.Height)
		if len(job.GetArtifacts()) != 0 {
			return fmt.Errorf("unexpected raster for hand observation")
		}
		if err := validateHandResult(job.GetHandLandmarks(), plan.ImageArtifactID, width, height); err != nil {
			return err
		}
	} else if job.GetHandLandmarks() != nil {
		return fmt.Errorf("unexpected hand result for job state")
	}
	if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		if record.resolvedAssembly == nil || len(job.GetArtifacts()) != 1 {
			return fmt.Errorf("completed material normal map requires one captured image and one output")
		}
		artifact := job.GetArtifacts()[0]
		in, ok := findCapturedInputByRoleKindOrdinal(record.resolvedAssembly.Inputs, mediacustody.RoleSource, mediacustody.MediaKindImage, 0)
		if !ok || in.Width <= 0 || in.Height <= 0 {
			return fmt.Errorf("completed material normal map requires captured source dimensions")
		}
		if artifact.GetMimeType() != "image/png" || artifact.GetSizeBytes() <= 0 ||
			artifact.GetWidth() != in.Width || artifact.GetHeight() != in.Height {
			return fmt.Errorf("material normal map must be a source-aligned PNG")
		}
	}
	if err := validateCapturedVoiceConvert(record.job, record.resolvedAssembly); err != nil {
		return err
	}
	if err := validateCapturedMusicTranscription(record.job, record.resolvedAssembly); err != nil {
		return err
	}
	if err := validateMusicGenerationResult(record.job); err != nil {
		return err
	}
	if err := validateScenarioJobAnnotationResult(record.job, record.resolvedAssembly); err != nil {
		return err
	}
	if err := validateScenarioJobSpeakerEmbeddingResult(record.job, record.resolvedAssembly); err != nil {
		return err
	}
	if err := validateScenarioJobVoiceResultPair(record.job, record.voiceAsset, record.voiceReference); err != nil {
		return err
	}
	if err := validateDocumentJobResult(record.job, record.resolvedAssembly); err != nil {
		return err
	}
	return validateScenarioJobVisionResult(record.job, record.resolvedAssembly, record.visionLocate)
}

// @nimi-authority: rule.nimi.runtime.service-operations.r036
func validateScenarioJobVisionResult(job *runtimev1.ScenarioJob, assembly *localResolvedAssembly, result *runtimev1.VisionLocateResult) error {
	completed := job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED
	if !completed {
		if result != nil {
			return fmt.Errorf("Locate result is not consistent with its Job state")
		}
		return nil
	}
	if result == nil || assembly == nil || assembly.LoadPlan.Vision == nil || len(job.GetArtifacts()) != 0 {
		return fmt.Errorf("completed Locate Job requires its sole typed result")
	}
	spec := &runtimev1.VisionLocateScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, spec); err != nil {
		return err
	}
	return localexecution.ValidateVisionLocateResult(result, spec, assembly.LoadPlan.Vision.Width, assembly.LoadPlan.Vision.Height)
}

func (s *scenarioJobStore) completedVisionResult(jobID string) (*runtimev1.VisionLocateResult, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record := s.jobs[jobID]
	if record == nil || record.visionLocate == nil || validateScenarioJobVisionResult(record.job, record.resolvedAssembly, record.visionLocate) != nil {
		return nil, false
	}
	return cloneVisionLocateResult(record.visionLocate), true
}

func (s *Service) completeVisionScenarioJob(jobID string, result *runtimev1.VisionLocateResult, work ...context.Context) error {
	var err error
	for attempt := 1; attempt <= maxScenarioJobTerminalPersistenceAttempts; attempt++ {
		entered := false
		err = s.scenarioJobs.withJobWorkAuthority(jobID, func() error {
			entered = true
			_, _, cause := s.scenarioJobs.transitionWithResults(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, nil, nil, result, func(job *runtimev1.ScenarioJob) {
				job.ProgressPercent = 100
				job.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
				job.ReasonDetail = ""
			}, work...)
			return cause
		})
		if err != nil && !entered {
			s.scenarioJobs.failJobWorkAuthority(jobID, err, work...)
			return err
		}
		if err == nil {
			return nil
		}
		s.logScenarioJobPersistenceFailure("Locate Job result persistence failed", "job_id", jobID, "attempt", attempt, "error", err)
	}
	if !s.scenarioJobs.hasResultCandidate(jobID) {
		s.scenarioJobs.recordPersistenceIssue(jobID)
	}
	return err
}
