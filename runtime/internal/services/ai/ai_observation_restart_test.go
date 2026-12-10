package ai

import (
	"context"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"google.golang.org/protobuf/types/known/timestamppb"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
)

func TestRecoveredTerminalScenarioJobSettlesUnconfirmedObservation(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "local-state.json")
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	backend, err := runtimepersistence.Open(logger, statePath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := backend.Close(); err != nil {
			t.Errorf("backend.Close: %v", err)
		}
	}()

	store, err := newScenarioJobStoreForLocalStatePath(statePath)
	if err != nil {
		t.Fatal(err)
	}
	const jobID = "interrupted-job"
	createLocalScenarioJobForDatabaseTest(t, store, jobID, "", "")
	transitionScenarioJobForDatabaseTest(t, store, jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED)
	transitionScenarioJobForDatabaseTest(t, store, jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	job, _ := store.get(jobID)
	accountID := job.GetHead().GetSubjectUserId()

	owner := aitelemetry.Open(backend, logger)
	for _, id := range []string{jobID, "owner-not-recovered"} {
		owner.Begin(aitelemetry.Facts{
			AccountID: accountID, OperationID: id, Source: aitelemetry.Source{Kind: "home"},
			Capability: "text.generate", Route: runtimev1.DesktopAIExecutionRoute_DESKTOP_AI_EXECUTION_ROUTE_LOCAL,
			Models: []*runtimev1.DesktopAIExecutionModel{{ModelId: "local-model"}},
		})
	}
	if err := owner.Close(); err != nil {
		t.Fatal(err)
	}

	recovered, err := newScenarioJobStoreForLocalStatePath(statePath)
	if err != nil {
		t.Fatal(err)
	}
	interrupted, _ := recovered.get(jobID)
	if interrupted.GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
		t.Fatalf("expected a recovered terminal job, got %v", interrupted)
	}
	owner = aitelemetry.Open(backend, logger)
	defer func() {
		if err := owner.Close(); err != nil {
			t.Errorf("owner.Close: %v", err)
		}
	}()
	if got := len(owner.UnconfirmedOperationIDs()); got != 2 {
		t.Fatalf("expected two unconfirmed attempts on restart, got %d", got)
	}

	recovered.mu.Lock()
	row := recovered.jobs[jobID]
	row.terminalAt = time.Now().Add(-scenarioJobRetention - time.Minute).UTC()
	row.createdAt = row.terminalAt.Add(-time.Second)
	row.job.CreatedAt = timestamppb.New(row.createdAt)
	row.updatedAt = row.terminalAt
	row.job.UpdatedAt = timestamppb.New(row.terminalAt)
	row.job.Usage = &runtimev1.UsageStats{InputTokens: 11}
	recovered.markDurableJobChangedLocked(jobID)
	err = recovered.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistLoad})
	recovered.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(logger, nil, nil, config.Config{LocalStatePath: statePath}, WithAIObservationStore(owner))
	if err != nil {
		t.Fatal(err)
	}
	if _, found := service.scenarioJobs.get(jobID); found {
		t.Fatal("expired terminal job was not pruned")
	}
	if err := owner.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if ids := owner.UnconfirmedOperationIDs(); len(ids) != 0 {
		t.Fatalf("prior-generation sync attempt and terminal job must both settle, got %v", ids)
	}
	var persistedTerminals, unreportedUsage int
	if err := backend.DB().QueryRow(`SELECT count(*), count(*) FILTER (WHERE json_extract(record, '$.usage') IS NULL)
		FROM runtime_ai_usage_attempt WHERE operation_id=? AND terminal_ns>0`, jobID).Scan(&persistedTerminals, &unreportedUsage); err != nil {
		t.Fatal(err)
	}
	if persistedTerminals != 1 || unreportedUsage != 0 {
		t.Fatalf("terminal record or missing usage was not preserved: %d / %d", persistedTerminals, unreportedUsage)
	}
	var unknown int
	if err := backend.DB().QueryRow(`SELECT count(*) FROM runtime_ai_usage_attempt WHERE operation_id=? AND terminal_ns>0 AND json_extract(record,'$.usage') IS NULL`, "owner-not-recovered").Scan(&unknown); err != nil || unknown != 1 {
		t.Fatalf("sync attempt settled with unknown usage = %d, %v", unknown, err)
	}
}
