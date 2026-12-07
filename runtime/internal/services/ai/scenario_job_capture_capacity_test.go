package ai

import (
	"context"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestAdmitScenarioCaptureRowDoesNotLeakWhenJobBodiesUnavailable(t *testing.T) {
	svc := newTestService(nil)
	// Use an in-memory artifact store that does NOT implement runtimeartifact.JobBodyStore
	// so store.jobBodies stays nil and admitScenarioCaptureRow fails on body custody check.
	svc.runtimeArtifacts = nil

	now := time.Now().UTC()
	job := &runtimev1.ScenarioJob{
		JobId:         "job-capture-no-body-store",
		Head:          &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		Status:        runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		CreatedAt:     timestamppb.New(now),
		UpdatedAt:     timestamppb.New(now),
	}
	record := &scenarioJobRecord{
		job:       cloneScenarioJob(job),
		createdAt: now,
		updatedAt: now,
	}
	_, release := svc.scenarioJobs.captureRowScope(context.Background(), job)
	defer release()

	err := svc.admitScenarioCaptureRow(record, []runtimeartifact.JobBodySlot{{ArtifactID: "in-0", MaxBytes: 64}})
	if err == nil {
		t.Fatal("expected error when JobBodyStore is unavailable")
	}

	svc.scenarioJobs.mu.RLock()
	leaked := len(svc.scenarioJobs.captureRows)
	svc.scenarioJobs.mu.RUnlock()
	if leaked != 0 {
		t.Fatalf("admitScenarioCaptureRow leaked %d captureRows when JobBodyStore is unavailable", leaked)
	}
}
