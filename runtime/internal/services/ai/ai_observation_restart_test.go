package ai

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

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
	defer backend.Close()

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
	defer owner.Close()
	if got := len(owner.UnconfirmedOperationIDs()); got != 2 {
		t.Fatalf("expected two unconfirmed attempts on restart, got %d", got)
	}

	service := &Service{scenarioJobs: recovered}
	service.SetAIObservationStore(owner)
	if err := owner.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if ids := owner.UnconfirmedOperationIDs(); len(ids) != 1 || ids[0] != "owner-not-recovered" {
		t.Fatalf("must settle only the verified terminal operation, got %v", ids)
	}
	var persistedTerminals, unreportedUsage int
	if err := backend.DB().QueryRow(`SELECT count(*), count(*) FILTER (WHERE json_extract(record, '$.usage') IS NULL)
		FROM runtime_ai_usage_attempt WHERE operation_id=? AND terminal_ns>0`, jobID).Scan(&persistedTerminals, &unreportedUsage); err != nil {
		t.Fatal(err)
	}
	if persistedTerminals != 1 || unreportedUsage != 1 {
		t.Fatalf("terminal record or missing usage was not preserved: %d / %d", persistedTerminals, unreportedUsage)
	}
}
