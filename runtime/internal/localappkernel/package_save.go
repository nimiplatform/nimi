package localappkernel

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

type installedSaveRegistration struct {
	handle, appID, sourceRef, payloadDigest, saveSubject string
	class                                                SourceClass
	installed                                            bool
}

func (s *RegistrationStore) currentSaveRegistration(ctx context.Context, q registrationQuerier, account, subject string) (installedSaveRegistration, error) {
	var r installedSaveRegistration
	err := q.QueryRowContext(ctx, `SELECT c.registration_handle,c.app_id,c.source_class,c.source_ref,b.payload_root_digest,
		EXISTS(SELECT 1 FROM committed_app_release p WHERE p.app_id=c.app_id AND p.source_class=c.source_class AND p.registration_handle=c.registration_handle),
		COALESCE(k.storage_subject,'')
		FROM canonical_registration c JOIN current_host_binding b USING(registration_handle)
		LEFT JOIN installed_app_save_binding k ON k.registration_handle=c.registration_handle AND k.host_install_id=b.host_install_id
		  AND k.local_os_user_scope=b.local_os_user_scope AND k.account_id=?
		WHERE c.registered_app_subject=? AND c.state='active' AND b.host_install_id=? AND b.local_os_user_scope=?`,
		account, subject, s.kernel.hostInstallID, s.kernel.anchor).Scan(&r.handle, &r.appID, &r.class, &r.sourceRef, &r.payloadDigest, &r.installed, &r.saveSubject)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return r, err
}

// ResolveSaveSubject returns a disk partition name only. Authorization, grants,
// artifact ownership and session invalidation always use the live subject.
// @nimi-authority: rule.nimi.runtime.app-surface.r040
func (s *RegistrationStore) ResolveSaveSubject(ctx context.Context, account, subject string, hasData func(string) (bool, error)) (string, error) {
	if s == nil || s.kernel == nil || account == "" || subject == "" || hasData == nil {
		return "", ErrInvalidArgument
	}
	r, err := s.currentSaveRegistration(ctx, s.kernel.db, account, subject)
	if err != nil {
		return "", err
	}
	if !r.installed {
		return subject, nil
	}
	if r.saveSubject != "" {
		return r.saveSubject, nil
	}
	tx, err := s.kernel.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback() }()
	// Serialize first use with another reader and the package lifecycle commit.
	r, err = s.currentSaveRegistration(ctx, tx, account, subject)
	if err != nil {
		return "", err
	}
	if !r.installed {
		return "", ErrStateConflict
	}
	if r.saveSubject != "" {
		return r.saveSubject, nil
	}
	key := subject
	current, err := hasData(subject)
	if err != nil {
		return "", err
	}
	if !current {
		key, err = s.priorSaveSubject(ctx, tx, r, account, subject, hasData)
		if err != nil {
			return "", err
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO installed_app_save_binding(host_install_id,local_os_user_scope,account_id,registration_handle,storage_subject)
		VALUES(?,?,?,?,?)`, s.kernel.hostInstallID, s.kernel.anchor, account, r.handle, key)
	if err != nil {
		return "", fmt.Errorf("bind installed App save: %w", err)
	}
	if err := s.kernel.commitTransaction(tx); err != nil {
		return "", err
	}
	return key, nil
}

// Local imports have no Registry publisher identity. Only matching program bytes
// or an update actually committed to the same registration link their versions.
func (s *RegistrationStore) priorSaveSubject(ctx context.Context, tx *sql.Tx, current installedSaveRegistration, account, subject string, hasData func(string) (bool, error)) (string, error) {
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE registrations AS (
		SELECT c.registration_handle AS handle,c.registered_app_subject AS subject,c.state,c.tombstoned_unix_nano,
		       c.created_unix_nano,b.payload_root_digest AS digest
		FROM canonical_registration c JOIN current_host_binding b USING(registration_handle)
		WHERE c.app_id=? AND c.source_class=? AND c.source_ref=? AND c.immutable_lineage_id<>''
		  AND b.host_install_id=? AND b.local_os_user_scope=? AND (c.state='tombstoned' OR c.registration_handle=?)
	), witnessed(handle,digest) AS (
		SELECT handle,digest FROM registrations WHERE digest<>''
		UNION
		SELECT r.handle,json_extract(j.previous_release_json,'$.PayloadRootDigest')
		FROM app_package_job j JOIN registrations r ON r.handle=json_extract(NULLIF(j.previous_release_json,''),'$.RegistrationHandle')
		WHERE j.app_id=? AND j.source_class='user_imported' AND j.kind='update' AND j.phase='completed'
		  AND json_extract(NULLIF(j.previous_release_json,''),'$.PayloadRootDigest')<>''
	), related(digest) AS (
		SELECT ? WHERE ?<>''
		UNION
		SELECT sibling.digest FROM related JOIN witnessed v ON v.digest=related.digest JOIN witnessed sibling ON sibling.handle=v.handle
	)
	SELECT r.subject,COALESCE(k.storage_subject,'')
	FROM registrations r LEFT JOIN installed_app_save_binding k ON k.registration_handle=r.handle
	 AND k.host_install_id=? AND k.local_os_user_scope=? AND k.account_id=?
	WHERE r.state='tombstoned' AND (?='verified' OR r.digest IN related)
	ORDER BY r.tombstoned_unix_nano DESC,r.created_unix_nano DESC,r.handle`,
		current.appID, current.class, current.sourceRef, s.kernel.hostInstallID, s.kernel.anchor, current.handle,
		current.appID, current.payloadDigest, current.payloadDigest, s.kernel.hostInstallID, s.kernel.anchor, account, current.class)
	if err != nil {
		return "", err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var prior, bound string
		if err := rows.Scan(&prior, &bound); err != nil {
			return "", err
		}
		// A previously bound save can be intentionally empty.
		if bound != "" {
			return bound, nil
		}
		found, err := hasData(prior)
		if err != nil {
			return "", err
		}
		if found {
			return prior, nil
		}
	}
	return subject, rows.Err()
}
