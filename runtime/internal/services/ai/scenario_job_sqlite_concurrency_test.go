package ai

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func TestScenarioSQLiteConcurrentWriters(t *testing.T) {
	const writers, perWriter = 8, 12
	state := filepath.Join(t.TempDir(), "state.json")
	ledger, err := runtimepersistence.Open(nil, state)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ledger.Close() })
	usage := aitelemetry.Open(ledger, nil)
	t.Cleanup(func() { _ = usage.Close() })
	artifacts, err := runtimeartifact.NewDiskStore(filepath.Join(filepath.Dir(state), "artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	stores := make([]*scenarioJobStore, writers)
	for i := range stores {
		var err error
		stores[i], err = newScenarioJobStoreForLocalStatePath(state)
		if err != nil {
			t.Fatal(err)
		}
	}
	// Empty, concurrent first writers exercise schema creation as well as WAL contention.
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i, store := range stores {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			for j := 0; j < perWriter; j++ {
				id := fmt.Sprintf("writer-%d-job-%d", i, j)
				job, assembly := localScenarioJobForPersistenceTest(t, id, "loadout-"+id, "recipe-concurrent", "1")
				if _, ok, err := store.createOwnedAndBindAssemblyChecked(job, nil, nil, "scope-"+id, assembly); err != nil || !ok {
					t.Errorf("%s create: %v", id, err)
					return
				}
				if err := artifacts.Put(id, runtimeartifact.ArtifactRecord{Owner: &runtimeartifact.ArtifactOwner{SubjectUserID: "account", AppID: "app.test"}, Bytes: []byte(id), MimeType: "application/octet-stream"}); err != nil {
					t.Errorf("publish artifact: %v", err)
					return
				}
				now := time.Now().UTC()
				if err := usage.Record(aitelemetry.Record{Facts: aitelemetry.Facts{AccountID: "account", OperationID: id, Capability: "text.generate", Source: aitelemetry.Source{Kind: "app", ID: "app.test"}}, ID: id, Revision: 1, StartedAt: now, ObservedAt: now, TerminalAt: now}); err != nil {
					t.Errorf("write usage: %v", err)
					return
				}
				for _, status := range []runtimev1.ScenarioJobStatus{runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED} {
					if _, ok, err := store.transition(id, status, scenarioJobEventForStatus(status), nil); err != nil || !ok {
						t.Errorf("%s transition: %v", id, err)
						return
					}
				}
			}
		}()
	}
	close(start)
	wg.Wait()
	if t.Failed() {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := usage.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	summary, err := usage.Summary(ctx, "account", time.Now().Add(-time.Hour), time.Now().Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if got := summary.GetTotals().GetAttemptCount(); got != writers*perWriter {
		t.Fatalf("committed usage attempts = %d", got)
	}
	reopened, err := newScenarioJobStoreForLocalStatePath(state)
	if err != nil {
		t.Fatal(err)
	}
	if len(reopened.jobs) != writers*perWriter || len(reopened.idempotency) != writers*perWriter {
		t.Fatalf("lost commits: %d jobs, %d bindings", len(reopened.jobs), len(reopened.idempotency))
	}
	for id, r := range reopened.jobs {
		if body, ok := artifacts.Get(id); !ok || string(body.Bytes) != id {
			t.Fatalf("missing artifact for %s", id)
		}
		if r.job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("lost terminal fact for %s", id)
		}
	}
}

func TestScenarioSQLiteKilledWriterRecoversCommittedWAL(t *testing.T) {
	const childEnv = "NIMI_TEST_SCENARIO_KILL_WRITER_PATH"
	if state := os.Getenv(childEnv); state != "" {
		store, err := newScenarioJobStoreForLocalStatePath(state)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistMaintenance}); err != nil {
			t.Fatal(err)
		}
		db, err := openScenarioJobDatabase(store.durablePath, false, false)
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := db.Close(); err != nil {
				t.Errorf("close writer database: %v", err)
			}
		}()
		var version int
		if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
			t.Fatal(err)
		}
		createLocalScenarioJobForDatabaseTest(t, store, "crash-job", "crash-scope", "")
		transitionScenarioJobForDatabaseTest(t, store, "crash-job", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
		tx, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := tx.Rollback(); err != nil {
				t.Errorf("roll back uncommitted writer: %v", err)
			}
		}()
		if _, err = tx.Exec("DELETE FROM scenario_rows"); err != nil {
			t.Fatal(err)
		}
		fmt.Println("writer holds uncommitted transaction")
		time.Sleep(time.Minute)
		return
	}
	state := filepath.Join(t.TempDir(), "state.json")
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestScenarioSQLiteKilledWriterRecoversCommittedWAL$")
	cmd.Env = append(os.Environ(), childEnv+"="+state)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	ready := false
	scanner := bufio.NewScanner(out)
	for scanner.Scan() {
		if scanner.Text() == "writer holds uncommitted transaction" {
			ready = true
			break
		}
		t.Log(scanner.Text())
	}
	if !ready {
		_ = cmd.Wait()
		t.Fatal("writer did not reach uncommitted transaction")
	}
	info, statErr := os.Stat(scenarioJobStorePathForLocalStatePath(state) + "-wal")
	killErr := cmd.Process.Kill()
	_ = cmd.Wait()
	if statErr != nil || info.Size() == 0 || killErr != nil {
		t.Fatalf("WAL not observed before process termination: %v %v", statErr, killErr)
	}
	store, err := newScenarioJobStoreForLocalStatePath(state)
	if err != nil {
		t.Fatal(err)
	}
	job, ok := store.getByIdempotency("crash-scope")
	if !ok || job.GetJobId() != "crash-job" || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("missing committed Job after process termination: %v", job)
	}
}
