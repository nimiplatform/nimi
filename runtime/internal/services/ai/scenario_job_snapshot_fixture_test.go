package ai

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
)

type scenarioJobDiskSnapshot struct {
	RecoveryIncomplete bool                              `json:"recovery_incomplete,omitempty"`
	Version            int                               `json:"version"`
	Records            []scenarioJobDiskRecord           `json:"records"`
	Idempotency        []scenarioJobDiskIdempotencyEntry `json:"idempotency,omitempty"`
	PendingCustody     []scenarioJobDiskPendingCustody   `json:"pending_credential_custody,omitempty"`
}

// inspectScenarioJobRowsForTest exposes only committed logical rows for content assertions.
func inspectScenarioJobRowsForTest(path string) ([]byte, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, err
	}
	data, err := readScenarioJobDatabase(path)
	if err != nil {
		return nil, err
	}
	doc := scenarioJobDiskRawSnapshot{Version: 1, RecoveryIncomplete: data.fenced, Records: []json.RawMessage{}}
	for _, r := range data.rows["records"] {
		doc.Records = append(doc.Records, r.raw)
	}
	for _, r := range data.rows["idempotency"] {
		doc.Idempotency = append(doc.Idempotency, r.raw)
	}
	for _, r := range data.rows["pending_credential_custody"] {
		doc.PendingCustody = append(doc.PendingCustody, r.raw)
	}
	return json.Marshal(doc)
}

// Direct SQL is intentional: corruption fixtures must bypass the validated writer.
func seedScenarioJobRowsForTest(path string, payload []byte) (returnErr error) {
	var doc scenarioJobDiskRawSnapshot
	if err := json.Unmarshal(payload, &doc); err != nil {
		return os.WriteFile(path, payload, 0600)
	}
	db, err := openScenarioJobDatabase(path, true, false)
	if err != nil {
		return err
	}
	defer func() { returnErr = errors.Join(returnErr, db.Close()) }()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer rollbackScenarioTransaction(tx)
	if _, err = tx.Exec(scenarioDBSchema); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM scenario_rows"); err != nil {
		return err
	}
	if _, err = tx.Exec("UPDATE scenario_state SET recovery_incomplete=?", doc.RecoveryIncomplete); err != nil {
		return err
	}
	for section, rr := range map[string][]json.RawMessage{"records": doc.Records, "idempotency": doc.Idempotency, "pending_credential_custody": doc.PendingCustody} {
		used := map[string]bool{}
		for i, r := range rr {
			var f struct {
				Job struct {
					ID string `json:"job_id"`
				} `json:"job"`
				Scope string `json:"scope_key"`
				JobID string `json:"job_id"`
			}
			_ = json.Unmarshal(r, &f)
			id := f.Job.ID
			if section == "idempotency" {
				id = f.Scope
			} else if section == "pending_credential_custody" {
				id = f.JobID
			}
			if used[id] || id == "" {
				id = fmt.Sprintf("malformed-fixture-key-%d", i)
			}
			used[id] = true
			if _, err = tx.Exec("INSERT INTO scenario_rows(section,id,revision,value) VALUES (?,?,1,?)", section, id, []byte(r)); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

type scenarioJobDiskRawSnapshot struct {
	RecoveryIncomplete bool              `json:"recovery_incomplete,omitempty"`
	Version            int               `json:"version"`
	Records            []json.RawMessage `json:"records"`
	Idempotency        []json.RawMessage `json:"idempotency,omitempty"`
	PendingCustody     []json.RawMessage `json:"pending_credential_custody,omitempty"`
}
