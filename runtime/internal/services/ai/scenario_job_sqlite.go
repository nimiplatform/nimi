package ai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

type scenarioRowKey struct{ section, id string }

type scenarioJobDurableState struct {
	current  bool
	fenced   bool
	changed  map[string]struct{}
	versions map[scenarioRowKey]int64
	rowBytes map[string]int64
	controls map[scenarioRowKey]struct{}
	// Counts committed content mutations for the synchronous execution write budget.
	contentWritten func(int)
}

func newScenarioJobDurableState() scenarioJobDurableState {
	return scenarioJobDurableState{
		changed:  make(map[string]struct{}),
		controls: make(map[scenarioRowKey]struct{}),
		versions: make(map[scenarioRowKey]int64),
		rowBytes: make(map[string]int64),
	}
}

func (s *scenarioJobStore) markDurableJobChangedLocked(id string) {
	if s.durablePath != "" && id != "" {
		s.durable.changed[id] = struct{}{}
	}
}

func (s *scenarioJobStore) markDurableControlChangedLocked(section, id string) {
	if s.durablePath != "" {
		s.durable.controls[scenarioRowKey{section, id}] = struct{}{}
	}
}

const scenarioDBSchema = `
CREATE TABLE IF NOT EXISTS scenario_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), recovery_incomplete INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS scenario_rows (
 section TEXT NOT NULL CHECK(section IN ('records','idempotency','pending_credential_custody')),
 id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 value BLOB NOT NULL,
 PRIMARY KEY(section,id)
) WITHOUT ROWID;
PRAGMA user_version=1;`

// Each operation closes its connection when it releases the transaction. This
// lets SQLite checkpoint the last writer and keeps retired private rows out of
// an indefinitely idle WAL on both desktop platforms.
func openScenarioJobDatabase(path string, create, initialFenced bool) (*sql.DB, error) {
	if create {
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			if err := initializeScenarioJobDatabase(path, initialFenced); err != nil {
				return nil, err
			}
		} else if err != nil {
			return nil, err
		}
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	dsn := runtimepersistence.SQLiteFileURI(abs, "mode=rw&_pragma=busy_timeout(10000)&_pragma=synchronous(FULL)&_pragma=secure_delete(ON)&_txlock=immediate")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// A cleanup failure after Commit cannot change the outcome of the transaction.
func closeScenarioDatabaseResource(resource io.Closer) {
	if err := resource.Close(); err != nil {
		slog.Warn("close ScenarioJob database resource", "error", err)
	}
}

func rollbackScenarioTransaction(tx *sql.Tx) {
	if err := tx.Rollback(); err != nil && !errors.Is(err, sql.ErrTxDone) {
		slog.Error("roll back ScenarioJob transaction", "error", err)
	}
}

// Publish a closed, checkpointed database. Linking without replacement also
// preserves any database published by another writer during initialization.
func initializeScenarioJobDatabase(path string, initialFenced bool) (returnErr error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".scenario-jobs-*.tmp")
	if err != nil {
		return err
	}
	name := f.Name()
	defer func() {
		if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			returnErr = errors.Join(returnErr, err)
		}
	}()
	if err := f.Close(); err != nil {
		return err
	}
	db, err := openScenarioJobDatabase(name, false, false)
	if err != nil {
		return err
	}
	if err = enableScenarioWAL(db); err == nil {
		_, err = db.Exec(scenarioDBSchema)
	}
	if err == nil {
		_, err = db.Exec("INSERT INTO scenario_state VALUES (1, ?)", initialFenced)
	}
	if err = errors.Join(err, db.Close()); err != nil {
		return err
	}
	if err := os.Link(name, path); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	return nil
}

// Switching a fresh database out of rollback-journal mode requires an
// exclusive lock. SQLite can return BUSY immediately for this lock upgrade
// even with busy_timeout. Regular transactions use SQLite's own busy handler.
func enableScenarioWAL(db *sql.DB) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	delay := time.Millisecond
	for {
		var mode string
		err := db.QueryRowContext(ctx, "PRAGMA journal_mode=WAL").Scan(&mode)
		if err == nil {
			if mode != "wal" {
				return fmt.Errorf("ScenarioJob database journal mode is %s", mode)
			}
			return nil
		}
		var sq *sqlite.Error
		if !errors.As(err, &sq) || sq.Code()&255 != sqlite3.SQLITE_BUSY {
			return fmt.Errorf("enable ScenarioJob WAL: %w", err)
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("enable ScenarioJob WAL: %w", ctx.Err())
		case <-time.After(delay):
		}
		delay = min(2*delay, 50*time.Millisecond)
	}
}

type scenarioJobDatabaseRows struct {
	rows     map[string][]scenarioJobLoadRow
	versions map[scenarioRowKey]int64
	fenced   bool
}

var errScenarioDatabaseSchema = errors.New("unsupported ScenarioJob database schema")

func readScenarioJobDatabase(path string) (scenarioJobDatabaseRows, error) {
	out := scenarioJobDatabaseRows{rows: map[string][]scenarioJobLoadRow{}, versions: map[scenarioRowKey]int64{}}
	db, err := openScenarioJobDatabase(path, false, false)
	if err != nil {
		return out, err
	}
	defer closeScenarioDatabaseResource(db)
	tx, err := db.Begin()
	if err != nil {
		return out, err
	}
	defer rollbackScenarioTransaction(tx)
	var version int
	if err = tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return out, err
	}
	if version != scenarioJobDiskStoreVersion {
		return out, errScenarioDatabaseSchema
	}
	if err = tx.QueryRow("SELECT recovery_incomplete FROM scenario_state WHERE singleton=1").Scan(&out.fenced); err != nil {
		return out, err
	}
	rows, err := tx.Query("SELECT section,id,revision,value FROM scenario_rows ORDER BY section,id")
	if err != nil {
		return out, err
	}
	defer closeScenarioDatabaseResource(rows)
	for rows.Next() {
		var k scenarioRowKey
		var rev int64
		var raw []byte
		if err = rows.Scan(&k.section, &k.id, &rev, &raw); err != nil {
			return out, err
		}
		out.versions[k] = rev
		out.rows[k.section] = append(out.rows[k.section], scenarioJobLoadRow{key: k.id, index: len(out.rows[k.section]), raw: raw})
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	return out, tx.Commit()
}

func corruptScenarioJobDatabase(err error) bool {
	var sq *sqlite.Error
	return errors.Is(err, errScenarioDatabaseSchema) || (errors.As(err, &sq) && (sq.Code()&255 == sqlite3.SQLITE_CORRUPT || sq.Code()&255 == sqlite3.SQLITE_NOTADB))
}

// An absent database is not evidence of a lost Job after an interrupted
// corruption isolation. The quarantined database directory is moved atomically,
// including any committed WAL pages, before the fenced replacement is created.
func (s *scenarioJobStore) loadMissingScenarioDatabase() error {
	if _, err := os.Stat(filepath.Join(filepath.Dir(s.durablePath), "scenario-jobs.json")); err == nil {
		return fmt.Errorf("retired ScenarioJob data requires an explicit data-root reset before SQLite initialization")
	} else if !os.IsNotExist(err) {
		return err
	}
	files, err := os.ReadDir(s.quarantineDir())
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	for _, f := range files {
		if _, ok := scenarioJobQuarantineIsolatedAt(f.Name()); ok && f.IsDir() {
			s.recoveryIncomplete = true
			return s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistLoad})
		}
	}
	return nil
}

// AcknowledgeScenarioJobIsolation clears only the admission fence of an existing
// writer. Startup still validates every retained row before admitting work.
func AcknowledgeScenarioJobIsolation(databasePath string) error {
	db, err := openScenarioJobDatabase(databasePath, false, false)
	if err != nil {
		return err
	}
	defer closeScenarioDatabaseResource(db)
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer rollbackScenarioTransaction(tx)
	var version int
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version != scenarioJobDiskStoreVersion {
		return errScenarioDatabaseSchema
	}
	result, err := tx.Exec("UPDATE scenario_state SET recovery_incomplete=0 WHERE singleton=1 AND recovery_incomplete=1")
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return errors.New("no incomplete ScenarioJob recovery to acknowledge")
	}
	return tx.Commit()
}

func (s *scenarioJobStore) quarantineDir() string {
	return filepath.Join(filepath.Dir(filepath.Dir(s.durablePath)), scenarioJobIsolationQuarantineDirName)
}

func (s *scenarioJobStore) isolateScenarioDatabase(cause error) error {
	if err := os.MkdirAll(s.quarantineDir(), 0700); err != nil {
		return err
	}
	target := filepath.Join(s.quarantineDir(), fmt.Sprintf("%s.%d.database", scenarioJobDiskStoreFileName, time.Now().UnixNano()))
	if err := os.Rename(filepath.Dir(s.durablePath), target); err != nil {
		return fmt.Errorf("preserve corrupt scenario database: %w", err)
	}
	s.isolationDiagnostics = append(s.isolationDiagnostics, scenarioJobIsolationDiagnostic{Level: scenarioJobIsolationLevelDocument, ReasonCode: scenarioJobDocumentQuarantinedReason, Message: cause.Error(), QuarantinePath: filepath.Join(target, filepath.Base(s.durablePath)), RecordIndex: -1})
	s.recoveryIncomplete = true
	return s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistLoad})
}

// A separate reader can keep superseded private bytes in WAL even after the
// SQL rows are securely deleted. Disposal only acknowledges after checkpoint.
func (s *scenarioJobStore) reclaimScenarioWAL() error {
	if !s.durable.current || s.durablePath == "" {
		return nil
	}
	info, err := os.Stat(s.durablePath + "-wal")
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Size() == 0 {
		return nil
	}
	db, err := openScenarioJobDatabase(s.durablePath, false, false)
	if err != nil {
		return err
	}
	defer closeScenarioDatabaseResource(db)
	var busy, logFrames, checkpointed int
	if err = db.QueryRow("PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logFrames, &checkpointed); err != nil {
		return err
	}
	if busy != 0 {
		return errors.New("ScenarioJob WAL reclamation is waiting for an active reader")
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-incremental-persistence
func (s *scenarioJobStore) persistDurableJobsLocked(attempt scenarioJobPersistenceAttempt) (err error) {
	if s == nil {
		return nil
	}
	defer func() {
		if err == nil {
			for _, r := range s.jobs {
				r.terminalUnpersisted = false
			}
		}
	}()
	s.markDurableJobChangedLocked(attempt.JobID)
	if r := s.jobs[attempt.JobID]; r != nil {
		if err := validateScenarioJobRecordSizeWithRegistry(s.routeRegistry(), r); err != nil {
			return err
		}
	}
	if err := s.validateJobCapacityLocked(); err != nil {
		return err
	}
	if s.persistenceFailure != nil {
		if err := s.persistenceFailure(attempt); err != nil {
			return err
		}
	}
	if s.durablePath == "" {
		return nil
	}
	delta := map[scenarioRowKey][]byte{}
	for id := range s.durable.changed {
		key := scenarioRowKey{"records", id}
		r := s.jobs[id]
		if r == nil {
			if s.durable.versions[key] > 0 {
				delta[key] = nil
			}
			continue
		}
		row, err := scenarioJobDiskRecordForWithRegistry(s.routeRegistry(), id, r, true)
		if err != nil {
			return err
		}
		b, err := json.Marshal(row)
		if err != nil {
			return err
		}
		delta[key] = b
	}
	for key := range s.durable.controls {
		var value any
		switch key.section {
		case "idempotency":
			if item, ok := s.idempotency[key.id]; ok {
				value = scenarioJobDiskIdempotencyEntry{ScopeKey: key.id, JobID: item.jobID, BoundAt: item.boundAt}
			}
		case "pending_credential_custody":
			if item, ok := s.pendingCloudCustody[key.id]; ok {
				row, err := scenarioJobDiskPendingCustodyFor(key.id, item)
				if err != nil {
					return err
				}
				value = row
			}
		}
		if value == nil {
			if s.durable.versions[key] > 0 {
				delta[key] = nil
			}
			continue
		}
		raw, err := json.Marshal(value)
		if err != nil {
			return err
		}
		delta[key] = raw
	}
	if len(delta) == 0 && s.durable.current && s.durable.fenced == s.recoveryIncomplete {
		clear(s.durable.changed)
		clear(s.durable.controls)
		return nil
	}
	db, err := openScenarioJobDatabase(s.durablePath, !s.durable.current, s.recoveryIncomplete)
	if err != nil {
		return err
	}
	defer closeScenarioDatabaseResource(db)
	tx, err := db.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	defer rollbackScenarioTransaction(tx)
	var fenced bool
	if err := tx.QueryRow("SELECT recovery_incomplete FROM scenario_state WHERE singleton=1").Scan(&fenced); err != nil {
		return err
	}
	if fenced && !s.recoveryIncomplete {
		return errors.New("ScenarioJob database recovery state changed; reopen the store")
	}
	if s.recoveryIncomplete && !fenced {
		if _, err = tx.Exec("UPDATE scenario_state SET recovery_incomplete=1 WHERE singleton=1"); err != nil {
			return err
		}
	}
	var bytes int
	for k, v := range delta {
		prior := s.durable.versions[k]
		var result sql.Result
		switch {
		case v == nil:
			result, err = tx.Exec("DELETE FROM scenario_rows WHERE section=? AND id=? AND revision=?", k.section, k.id, prior)
		case prior == 0:
			result, err = tx.Exec("INSERT INTO scenario_rows(section,id,revision,value) VALUES (?,?,1,?)", k.section, k.id, v)
		default:
			result, err = tx.Exec("UPDATE scenario_rows SET revision=revision+1,value=? WHERE section=? AND id=? AND revision=?", v, k.section, k.id, prior)
		}
		if err != nil {
			return fmt.Errorf("write scenario %s: %w", k.section, err)
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return fmt.Errorf("scenario %s changed since it was read", k.section)
		}
		bytes += len(v)
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	for k, v := range delta {
		if v == nil {
			delete(s.durable.versions, k)
		} else {
			s.durable.versions[k]++
		}
		if k.section == "records" {
			if v == nil {
				delete(s.durable.rowBytes, k.id)
			} else {
				s.durable.rowBytes[k.id] = int64(len(v))
			}
		}
	}
	clear(s.durable.changed)
	clear(s.durable.controls)
	s.durable.current = true
	s.durable.fenced = s.recoveryIncomplete
	if s.durable.contentWritten != nil {
		s.durable.contentWritten(bytes)
	}
	return nil
}
