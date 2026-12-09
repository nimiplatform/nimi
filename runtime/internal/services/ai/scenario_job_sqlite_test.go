package ai

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	runtimecfg "github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func durableScenarioJobRowsForTest(t testing.TB, path string) (map[string]json.RawMessage, map[string]scenarioJobDiskIdempotencyEntry, map[string]scenarioJobDiskPendingCustody) {
	t.Helper()
	data, err := readScenarioJobDatabase(path)
	if err != nil {
		t.Fatal(err)
	}
	records := map[string]json.RawMessage{}
	bindings := map[string]scenarioJobDiskIdempotencyEntry{}
	custody := map[string]scenarioJobDiskPendingCustody{}
	for _, r := range data.rows["records"] {
		records[r.key] = r.raw
	}
	for _, r := range data.rows["idempotency"] {
		var v scenarioJobDiskIdempotencyEntry
		if err := json.Unmarshal(r.raw, &v); err != nil {
			t.Fatal(err)
		}
		bindings[r.key] = v
	}
	for _, r := range data.rows["pending_credential_custody"] {
		var v scenarioJobDiskPendingCustody
		if err := json.Unmarshal(r.raw, &v); err != nil {
			t.Fatal(err)
		}
		custody[r.key] = v
	}
	return records, bindings, custody
}

// assertScenarioJobStoreMirrorsMemory checks that reload would read exactly
// the in-memory state: every live row and nothing else.
func assertScenarioJobStoreMirrorsMemory(t *testing.T, store *scenarioJobStore) {
	t.Helper()
	store.mu.Lock()
	defer store.mu.Unlock()
	records, bindings, custody := durableScenarioJobRowsForTest(t, store.durablePath)
	if len(records) != len(store.jobs) {
		t.Fatalf("durable document holds %d Jobs, memory holds %d", len(records), len(store.jobs))
	}
	for jobID, record := range store.jobs {
		row, err := scenarioJobDiskRecordFor(jobID, record, false)
		if err != nil {
			t.Fatal(err)
		}
		want, err := json.Marshal(row)
		if err != nil {
			t.Fatal(err)
		}
		got, ok := records[jobID]
		if !ok || !bytes.Equal(compactJSONForTest(t, got), compactJSONForTest(t, want)) {
			t.Fatalf("durable row for scenario job %q differs from memory:\n got: %s\nwant: %s", jobID, got, want)
		}
	}
	if len(bindings) != len(store.idempotency) {
		t.Fatalf("durable document holds %d bindings, memory holds %d", len(bindings), len(store.idempotency))
	}
	for key, binding := range store.idempotency {
		got, ok := bindings[key]
		if !ok || got.JobID != binding.jobID || !got.BoundAt.Equal(binding.boundAt) {
			t.Fatalf("durable binding %q = %+v, memory = %+v", key, got, binding)
		}
	}
	if len(custody) != len(store.pendingCloudCustody) {
		t.Fatalf("durable document holds %d custody obligations, memory holds %d", len(custody), len(store.pendingCloudCustody))
	}
	for jobID, pending := range store.pendingCloudCustody {
		got, ok := custody[jobID]
		if !ok || got.Ref != pending.ref || !got.CapturedAt.Equal(pending.capturedAt) {
			t.Fatalf("durable custody %q = %+v, memory = %+v", jobID, got, pending)
		}
	}
}

func transitionScenarioJobForDatabaseTest(t *testing.T, store *scenarioJobStore, jobID string, status runtimev1.ScenarioJobStatus) {
	t.Helper()
	if _, transitioned, err := store.transition(jobID, status, scenarioJobEventForStatus(status), func(job *runtimev1.ScenarioJob) {
		if status == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			job.ProgressPercent = 100
		}
	}); err != nil || !transitioned {
		t.Fatalf("transition %q to %s: transitioned=%v err=%v", jobID, status, transitioned, err)
	}
}

func createLocalScenarioJobForDatabaseTest(t *testing.T, store *scenarioJobStore, jobID string, scope string, payload string) {
	t.Helper()
	job, assembly := localScenarioJobForPersistenceTest(t, jobID, "loadout-"+jobID, "recipe-sqlite", "1")
	if payload != "" {
		assembly.Request.Payload = json.RawMessage(payload)
	}
	if created, published, err := store.createOwnedAndBindAssemblyChecked(job, func() {}, nil, scope, assembly); err != nil || created == nil || !published {
		t.Fatalf("create %q = %#v, published=%v err=%v", jobID, created, published, err)
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-incremental-persistence
func TestScenarioJobDatabaseMirrorsEveryMutationPath(t *testing.T) {
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatal(err)
	}

	createLocalScenarioJobForDatabaseTest(t, store, "job-local", "scope-local", "")
	assertScenarioJobStoreMirrorsMemory(t, store)
	transitionScenarioJobForDatabaseTest(t, store, "job-local", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED)
	transitionScenarioJobForDatabaseTest(t, store, "job-local", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	assertScenarioJobStoreMirrorsMemory(t, store)
	if _, updated, err := store.updateProgress("job-local", 1, 2, 50); err != nil || !updated {
		t.Fatalf("progress: updated=%v err=%v", updated, err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)
	artifact := &runtimev1.ScenarioArtifact{ArtifactId: "artifact-local", MimeType: "text/plain", Bytes: []byte("result")}
	if _, committed, err := store.commitArtifact("job-local", artifact, 2, 2, 100); err != nil || !committed {
		t.Fatalf("artifact: committed=%v err=%v", committed, err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)
	transitionScenarioJobForDatabaseTest(t, store, "job-local", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	assertScenarioJobStoreMirrorsMemory(t, store)

	ref := beginCloudCredentialCustodyForTest(t, store, "job-cloud")
	assertScenarioJobStoreMirrorsMemory(t, store)
	cloud := completedScenarioJobForIsolationTest("job-cloud")
	cloud.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	if created, published, err := store.createOwnedAndBindCloudAssemblyChecked(cloud, func() {}, nil, "scope-cloud", cloudAssemblyForIsolationTest(t, cloud)); err != nil || created == nil || !published {
		t.Fatalf("create Cloud Job = %#v, published=%v err=%v", created, published, err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)
	transitionScenarioJobForDatabaseTest(t, store, "job-cloud", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if err := store.clearTerminalCloudCredentialCustody("job-cloud", ref); err != nil {
		t.Fatal(err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)
	abandonedRef := beginCloudCredentialCustodyForTest(t, store, "job-abandoned")
	if err := store.clearPendingCloudCredentialCustody("job-abandoned", abandonedRef); err != nil {
		t.Fatal(err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)

	createLocalScenarioJobForDatabaseTest(t, store, "job-canceled", "", "")
	if _, requested, err := store.requestCancel("job-canceled", "caller canceled"); err != nil || !requested {
		t.Fatalf("cancel: requested=%v err=%v", requested, err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)

	// A write failure is observation only; unrelated writes cannot publish a
	// fabricated terminal. A later real completion may still win normally.
	createLocalScenarioJobForDatabaseTest(t, store, "job-forced", "", "")
	store.recordPersistenceIssue("job-forced")
	if job, _ := store.get("job-forced"); job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED {
		t.Fatal("persistence issue fabricated a terminal")
	}
	transitionScenarioJobForDatabaseTest(t, store, "job-forced", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	createLocalScenarioJobForDatabaseTest(t, store, "job-after-forced", "", "")
	assertScenarioJobStoreMirrorsMemory(t, store)
	transitionScenarioJobForDatabaseTest(t, store, "job-after-forced", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)

	// Retention removal, with removed captured inputs folded out of history.
	store.mu.Lock()
	store.pruneLocked(time.Now().UTC().Add(scenarioJobRetention + time.Minute))
	err = store.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistMaintenance})
	store.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)

	createLocalScenarioJobForDatabaseTest(t, store, "job-final", "scope-final", "")
	transitionScenarioJobForDatabaseTest(t, store, "job-final", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	assertScenarioJobStoreMirrorsMemory(t, store)
	reopened, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(localStatePath)
	if err != nil {
		t.Fatal(err)
	}
	if diagnostics := reopened.IsolationDiagnostics(); len(diagnostics) != 0 {
		t.Fatalf("reload isolated journaled state: %+v", diagnostics)
	}
	for jobID, record := range store.jobs {
		got, ok := reopened.get(jobID)
		if !ok || !proto.Equal(got, record.job) {
			t.Fatalf("reloaded %q = %v, want %v", jobID, got, record.job)
		}
	}
	if len(reopened.jobs) != len(store.jobs) || len(reopened.idempotency) != len(store.idempotency) {
		t.Fatalf("reload holds jobs=%d bindings=%d, want %d and %d", len(reopened.jobs), len(reopened.idempotency), len(store.jobs), len(store.idempotency))
	}
}

func TestConcurrentTerminalCloudCustodyReleaseIsDurableAndIdempotent(t *testing.T) {
	store, err := newScenarioJobStoreForLocalStatePath(filepath.Join(t.TempDir(), "custody-state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := beginCloudCredentialCustodyForTest(t, store, "job-release")
	job := completedScenarioJobForIsolationTest("job-release")
	job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	if _, published, err := store.createOwnedAndBindCloudAssemblyChecked(job, func() {}, nil, "scope-release", cloudAssemblyForIsolationTest(t, job)); err != nil || !published {
		t.Fatalf("create: %v %v", published, err)
	}
	transitionScenarioJobForDatabaseTest(t, store, "job-release", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if err := store.clearTerminalCloudCredentialCustody("job-release", ref+"-foreign"); err == nil {
		t.Fatal("different outstanding custody reference was accepted")
	}
	finished := make(chan error, 8)
	for range 8 {
		go func() { finished <- store.clearTerminalCloudCredentialCustody("job-release", ref) }()
	}
	for range 8 {
		if err := <-finished; err != nil {
			t.Fatalf("duplicate terminal cleanup: %v", err)
		}
	}
	assertScenarioJobStoreMirrorsMemory(t, store)
	assembly, ok := store.cloudResolvedAssembly("job-release")
	if !ok || assembly.CredentialCustodyRef != "" {
		t.Fatal("terminal obligation was not cleared")
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-incremental-persistence
func TestScenarioJobRetentionSweepRemovesExpiredCapturedInputsFromDisk(t *testing.T) {
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatal(err)
	}
	const marker = "search query that must expire"
	createLocalScenarioJobForDatabaseTest(t, store, "job-expired", "", `{"input":[],"query":"`+marker+`"}`)
	transitionScenarioJobForDatabaseTest(t, store, "job-expired", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	// Age the terminal Job past retention.
	expiredAt := time.Now().UTC().Add(-scenarioJobRetention - time.Minute)
	store.mu.Lock()
	expired := store.jobs["job-expired"]
	expired.job.CreatedAt = timestamppb.New(expiredAt.Add(-time.Second))
	expired.job.UpdatedAt = timestamppb.New(expiredAt)
	expired.createdAt, expired.updatedAt, expired.terminalAt = expiredAt.Add(-time.Second), expiredAt, expiredAt
	err = store.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: "job-expired"})
	store.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}

	// Ordinary traffic prunes the expired Job and compacts before acknowledging
	// the deletion, so captured inputs never wait for another maintenance turn.
	createLocalScenarioJobForDatabaseTest(t, store, "job-live", "", "")
	if _, visible := store.get("job-expired"); visible {
		t.Fatal("expired Job remained live")
	}
	raw, err := os.ReadFile(store.durablePath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte(marker)) {
		t.Fatalf("pruned captured inputs survived acknowledged deletion: contains=%v", bytes.Contains(raw, []byte(marker)))
	}
	if err := store.maintainDurableState(time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(store.durablePath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte(marker)) {
		t.Fatal("retention sweep left expired captured inputs on disk")
	}
	if _, visible := store.get("job-live"); !visible {
		t.Fatal("retention sweep removed a live Job")
	}
	assertScenarioJobStoreMirrorsMemory(t, store)

	// A sweep with nothing expired writes nothing.
	before, err := os.ReadFile(store.durablePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.maintainDurableState(time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(store.durablePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("idle retention sweep rewrote the store: %v", err)
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-retention
func TestScenarioJobStartupRemovesCapturedInputsThatExpiredWhileStopped(t *testing.T) {
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatal(err)
	}
	const marker = "goal text that expired while Runtime was stopped"
	createLocalScenarioJobForDatabaseTest(t, store, "job-expired-offline", "", `{"input":[],"goal":"`+marker+`"}`)
	transitionScenarioJobForDatabaseTest(t, store, "job-expired-offline", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	expiredAt := time.Now().UTC().Add(-scenarioJobRetention - time.Minute)
	store.mu.Lock()
	expired := store.jobs["job-expired-offline"]
	expired.job.CreatedAt = timestamppb.New(expiredAt.Add(-time.Second))
	expired.job.UpdatedAt = timestamppb.New(expiredAt)
	expired.createdAt, expired.updatedAt, expired.terminalAt = expiredAt.Add(-time.Second), expiredAt, expiredAt
	err = store.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: "job-expired-offline"})
	store.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}

	svc, err := NewProtected(nil, nil, connector.NewConnectorStoreWithMemorySecrets(t.TempDir()), runtimecfg.Config{LocalStatePath: localStatePath})
	if err != nil {
		t.Fatal(err)
	}
	if _, visible := svc.scenarioJobs.get("job-expired-offline"); visible {
		t.Fatal("restart served a Job that expired while Runtime was stopped")
	}
	raw, err := os.ReadFile(svc.scenarioJobs.durablePath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte(marker)) {
		t.Fatal("restart kept captured inputs of a Job that expired while Runtime was stopped")
	}
}

func TestScenarioJobRetentionSweepDoesNotMaterializeAnUnwrittenStore(t *testing.T) {
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.maintainDurableState(time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(store.durablePath); !os.IsNotExist(err) {
		t.Fatalf("retention sweep created an empty store: %v", err)
	}
}

func terminalScenarioJobForEvictionTest(jobID string, appID string, mode runtimev1.ExecutionMode, terminalAt time.Time) *scenarioJobRecord {
	return &scenarioJobRecord{
		job: &runtimev1.ScenarioJob{
			JobId: jobID, Head: &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user"},
			ExecutionMode: mode, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		},
		terminalAt: terminalAt,
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-retention
func TestImmediateScenarioJobBurstCannotEvictSubmittedResults(t *testing.T) {
	store := newScenarioJobStore()
	now := time.Now().UTC()
	// Another App's finished media Job, older than every immediate Job.
	store.jobs["media-result"] = terminalScenarioJobForEvictionTest("media-result", "app.media", runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, now.Add(-20*time.Minute))
	burst := maxRetainedTerminalScenarioJobs + 60
	for i := 0; i < burst; i++ {
		mode := runtimev1.ExecutionMode_EXECUTION_MODE_SYNC
		if i%10 == 0 {
			mode = runtimev1.ExecutionMode_EXECUTION_MODE_STREAM
		}
		jobID := fmt.Sprintf("decide-%04d", i)
		store.jobs[jobID] = terminalScenarioJobForEvictionTest(jobID, "app.browser", mode, now.Add(-10*time.Minute).Add(time.Duration(i)*time.Millisecond))
	}
	store.mu.Lock()
	store.pruneJobsLocked(now)
	store.mu.Unlock()
	if _, ok := store.get("media-result"); !ok {
		t.Fatal("immediate burst evicted another App's submitted result")
	}
	if got := len(store.jobs) - 1; got != maxRetainedTerminalScenarioJobs {
		t.Fatalf("retained %d immediate Jobs, want %d", got, maxRetainedTerminalScenarioJobs)
	}
	for i := 0; i < burst; i++ {
		_, ok := store.get(fmt.Sprintf("decide-%04d", i))
		if wantEvicted := i < burst-maxRetainedTerminalScenarioJobs; ok == wantEvicted {
			t.Fatalf("immediate Job %d retained=%v, want oldest-first eviction within its class", i, ok)
		}
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-retention
func TestSubmittedScenarioJobsKeepTheirOwnCountBound(t *testing.T) {
	store := newScenarioJobStore()
	now := time.Now().UTC()
	store.jobs["decide-old"] = terminalScenarioJobForEvictionTest("decide-old", "app.browser", runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, now.Add(-25*time.Minute))
	extra := 3
	for i := 0; i < maxRetainedTerminalScenarioJobs+extra; i++ {
		jobID := fmt.Sprintf("image-%04d", i)
		store.jobs[jobID] = terminalScenarioJobForEvictionTest(jobID, "app.media", runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, now.Add(-10*time.Minute).Add(time.Duration(i)*time.Millisecond))
	}
	store.mu.Lock()
	store.pruneJobsLocked(now)
	store.mu.Unlock()
	if _, ok := store.get("decide-old"); !ok {
		t.Fatal("submitted Jobs evicted an immediate Job from the other class")
	}
	for i := 0; i < extra; i++ {
		if _, ok := store.get(fmt.Sprintf("image-%04d", i)); ok {
			t.Fatalf("oldest submitted Job %d survived its class bound", i)
		}
	}
	if got := len(store.jobs) - 1; got != maxRetainedTerminalScenarioJobs {
		t.Fatalf("retained %d submitted Jobs, want %d", got, maxRetainedTerminalScenarioJobs)
	}
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-isolation-evidence
func TestScenarioJobQuarantineCopiesExpireWithJobRetention(t *testing.T) {
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	root := filepath.Dir(scenarioJobStorePathForLocalStatePath(localStatePath))
	quarantine := filepath.Join(filepath.Dir(root), scenarioJobIsolationQuarantineDirName)
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(quarantine, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	copyName := func(isolatedAt time.Time, level string) string {
		return filepath.Join(quarantine, fmt.Sprintf("%s.%d.%s.json", scenarioJobDiskStoreFileName, isolatedAt.UnixNano(), level))
	}
	expiredRecords := copyName(now.Add(-scenarioJobIsolationRetention-time.Minute), scenarioJobQuarantineRecordsLevel)
	expiredDocument := filepath.Join(quarantine, fmt.Sprintf("%s.%d.database", scenarioJobDiskStoreFileName, now.Add(-48*time.Hour).UnixNano()))
	if err := os.MkdirAll(expiredDocument, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(expiredDocument, scenarioJobDiskStoreFileName), []byte("corrupt database"), 0600); err != nil {
		t.Fatal(err)
	}
	fresh := copyName(now.Add(-time.Minute), scenarioJobQuarantineRecordsLevel)
	foreign := filepath.Join(quarantine, "operator-notes.txt")
	interrupted := []string{filepath.Join(root, ".scenario-jobs-1.tmp"), filepath.Join(quarantine, ".scenario-jobs-2.tmp")}
	for _, path := range append([]string{expiredRecords, fresh, foreign}, interrupted...) {
		if err := os.WriteFile(path, []byte(`{"version":1,"records":[]}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	svc, err := NewProtected(nil, nil, connector.NewConnectorStoreWithMemorySecrets(t.TempDir()), runtimecfg.Config{LocalStatePath: localStatePath})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range append([]string{expiredRecords, expiredDocument}, interrupted...) {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("startup kept expired or interrupted copy %s: %v", filepath.Base(path), err)
		}
	}
	for _, path := range []string{fresh, foreign} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("startup removed %s: %v", filepath.Base(path), err)
		}
	}
	if err := svc.scenarioJobs.maintainDurableState(now.Add(scenarioJobIsolationRetention)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(fresh); !os.IsNotExist(err) {
		t.Fatalf("running sweep kept an expired quarantine copy: %v", err)
	}
	if _, err := os.Stat(foreign); err != nil {
		t.Fatalf("running sweep removed a file it did not write: %v", err)
	}
}

func TestScenarioJobQuarantineIsolatedAtReadsOnlyStoreWrittenNames(t *testing.T) {
	at := time.Unix(0, 1790199885489003400).UTC()
	for name, want := range map[string]bool{
		"scenario-jobs.sqlite3.1790199885489003400.records.json": true,
		"scenario-jobs.sqlite3.1790199885489003400.database":     true,
		"scenario-jobs.sqlite3.unreadable.document.json":         false,
		"scenario-jobs.sqlite3.1790199885489003400.other.json":   false,
		"local-state.json.1790199885489003400.records.json":      false,
		"scenario-jobs.sqlite3.-5.records.json":                  false,
	} {
		got, ok := scenarioJobQuarantineIsolatedAt(name)
		if ok != want || (ok && !got.Equal(at)) {
			t.Fatalf("%s isolated at %v ok=%v, want ok=%v", name, got, ok, want)
		}
	}
}

// benchmarkScenarioJobForTest clones one submitted local Job whose captured
// request is about the size of a real text.decide request.
func benchmarkScenarioJobForTest(template *runtimev1.ScenarioJob, jobID string, at time.Time) *runtimev1.ScenarioJob {
	job := proto.Clone(template).(*runtimev1.ScenarioJob)
	job.JobId, job.TraceId = jobID, "trace-"+jobID
	job.CreatedAt, job.UpdatedAt = timestamppb.New(at), timestamppb.New(at)
	return job
}

// retainedScenarioJobStoreForBenchmark holds retained terminal immediate Jobs
// that all share the template's captured inputs.
func retainedScenarioJobStoreForBenchmark(b *testing.B, retained int, template *runtimev1.ScenarioJob, assembly *localResolvedAssembly) *scenarioJobStore {
	b.Helper()
	store, err := newScenarioJobStoreForLocalStatePath(filepath.Join(b.TempDir(), "local-state.json"))
	if err != nil {
		b.Fatal(err)
	}
	now := time.Now().UTC()
	for i := 0; i < retained; i++ {
		jobID := fmt.Sprintf("job-retained-%05d", i)
		job := benchmarkScenarioJobForTest(template, jobID, now)
		job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED
		job.ProgressPercent = 100
		done := make(chan struct{})
		close(done)
		store.markDurableJobChangedLocked(jobID)
		store.jobs[jobID] = &scenarioJobRecord{
			job: job, resolvedAssembly: assembly, subscribers: make(map[uint64]chan *runtimev1.ScenarioJobEvent),
			done: done, doneClosed: true, createdAt: now, updatedAt: now, terminalAt: now,
		}
	}
	store.mu.Lock()
	err = store.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistLoad})
	store.mu.Unlock()
	if err != nil {
		b.Fatal(err)
	}
	return store
}

// BenchmarkScenarioJobStoreImmediateLifecycle measures the durable writes of
// one immediate Job (create, QUEUED, RUNNING, COMPLETED) against a store that
// already retains many terminal Jobs. Cost should not grow with retained.
func BenchmarkScenarioJobStoreImmediateLifecycle(b *testing.B) {
	template, assembly := localScenarioJobForPersistenceTest(b, "job-template", "loadout-bench", "recipe-bench", "1")
	assembly.Request.Payload = json.RawMessage(`{"input":[],"page":"` + strings.Repeat("page text words ", 1000) + `"}`)
	for _, retained := range []int{16, 256, 1024} {
		b.Run(fmt.Sprintf("retained=%d", retained), func(b *testing.B) {
			store := retainedScenarioJobStoreForBenchmark(b, retained, template, assembly)
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				jobID := fmt.Sprintf("job-bench-%08d", i)
				job := benchmarkScenarioJobForTest(template, jobID, time.Now().UTC())
				if _, published, err := store.createOwnedAndBindAssemblyChecked(job, func() {}, nil, "", assembly); err != nil || !published {
					b.Fatalf("create: %v", err)
				}
				for _, status := range []runtimev1.ScenarioJobStatus{
					runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED,
					runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING,
					runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
				} {
					if _, transitioned, err := store.transition(jobID, status, scenarioJobEventForStatus(status), nil); err != nil || !transitioned {
						b.Fatalf("transition %s: %v", status, err)
					}
				}
			}
		})
	}
}
