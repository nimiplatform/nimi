package localappkernel

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// This is the remote-source relation, not a second App permission catalog.
// Declarations, registered subjects and operation coverage keep their owners.
type RemoteAccessStore struct{ kernel *Kernel }

type RemoteAccessScope struct{ RealmEnvironmentID, AccountID, BindingID string }
type RemoteAccessSettings struct {
	BindingID string
	Enabled   bool
}
type RemoteSourceAccess struct {
	ClientID, RegistrationHandle string
	ApprovedRevision             uint64
	Paused                       bool
	AutoApproved                 bool
	BoundWakeLaunchSelector      string
}

type RemoteWakePolicy struct {
	LaunchSelector  string
	AppID           string
	AllowRemoteWake bool
}

type ConfirmRegistrationOptions struct {
	AutoApproved            bool
	RejectPaused            bool
	BoundWakeLaunchSelector string
}

// IsTier1AutoApprovalEligible enforces the AD-03 closed whitelist for Tier-1
// auto-admission: role MUST be "app" and every requested app_access domain MUST
// belong to {runtime.consume, realm.data, app.activity}. High-privilege roles
// (official_manager) and domains (remote.tunnel, agent.*, integration.*) are
// strictly excluded and require explicit Tier-2 PC confirmation.
func IsTier1AutoApprovalEligible(role string, appAccess []string) bool {
	if role != "app" || len(appAccess) == 0 {
		return false
	}
	for _, raw := range appAccess {
		switch raw {
		case "runtime.consume", "realm.data", "app.activity":
		default:
			return false
		}
	}
	return true
}

func (scope RemoteAccessScope) validate() error {
	for name, value := range map[string]string{"realm": scope.RealmEnvironmentID, "account": scope.AccountID, "binding": scope.BindingID} {
		if err := requireExactText(name, value); err != nil {
			return err
		}
	}
	return nil
}

func (store *RemoteAccessStore) Settings(ctx context.Context, realmID, accountID string) (RemoteAccessSettings, error) {
	if store == nil || store.kernel == nil {
		return RemoteAccessSettings{}, ErrInvalidArgument
	}
	if err := requireExactText("realm", realmID); err != nil {
		return RemoteAccessSettings{}, err
	}
	if err := requireExactText("account", accountID); err != nil {
		return RemoteAccessSettings{}, err
	}
	var settings RemoteAccessSettings
	err := store.kernel.db.QueryRowContext(ctx, `SELECT binding_id, enabled FROM remote_access_settings
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=?`,
		store.kernel.hostInstallID, store.kernel.anchor, realmID, accountID).Scan(&settings.BindingID, &settings.Enabled)
	if errors.Is(err, sql.ErrNoRows) {
		return RemoteAccessSettings{}, nil
	}
	if err != nil {
		return RemoteAccessSettings{}, fmt.Errorf("read remote access setting: %w", err)
	}
	return settings, nil
}

// @nimi-authority: rule.nimi.runtime.remote-access.source-admission
func (store *RemoteAccessStore) SetEnabled(ctx context.Context, scope RemoteAccessScope, enabled bool) error {
	if store == nil || store.kernel == nil {
		return ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return err
	}
	_, err := store.kernel.db.ExecContext(ctx, `INSERT INTO remote_access_settings(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,enabled)
		VALUES(?,?,?,?,?,?) ON CONFLICT(host_install_id,local_os_user_scope,realm_environment_id,account_id)
		DO UPDATE SET binding_id=excluded.binding_id,enabled=excluded.enabled`,
		store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID, enabled)
	if err != nil {
		return fmt.Errorf("set remote access setting: %w", err)
	}
	return nil
}

func (store *RemoteAccessStore) Source(ctx context.Context, scope RemoteAccessScope, clientID string) (RemoteSourceAccess, error) {
	if store == nil || store.kernel == nil {
		return RemoteSourceAccess{}, ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return RemoteSourceAccess{}, err
	}
	var access RemoteSourceAccess
	err := store.kernel.db.QueryRowContext(ctx, `SELECT client_id, registration_handle, approved_revision, paused, auto_approved, bound_wake_launch_selector FROM remote_source_access
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=? AND binding_id=? AND client_id=?`,
		store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID, clientID).
		Scan(&access.ClientID, &access.RegistrationHandle, &access.ApprovedRevision, &access.Paused, &access.AutoApproved, &access.BoundWakeLaunchSelector)
	if errors.Is(err, sql.ErrNoRows) {
		return RemoteSourceAccess{}, ErrNotFound
	}
	if err != nil {
		return RemoteSourceAccess{}, fmt.Errorf("read remote source access: %w", err)
	}
	return access, nil
}

func (store *RemoteAccessStore) Sources(ctx context.Context, scope RemoteAccessScope) ([]RemoteSourceAccess, error) {
	if store == nil || store.kernel == nil {
		return nil, ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return nil, err
	}
	rows, err := store.kernel.db.QueryContext(ctx, `SELECT client_id, registration_handle, approved_revision, paused, auto_approved, bound_wake_launch_selector FROM remote_source_access
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=? AND binding_id=? ORDER BY client_id`,
		store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID)
	if err != nil {
		return nil, fmt.Errorf("list remote sources: %w", err)
	}
	defer func() { _ = rows.Close() }()
	result := []RemoteSourceAccess{}
	for rows.Next() {
		var access RemoteSourceAccess
		if err := rows.Scan(&access.ClientID, &access.RegistrationHandle, &access.ApprovedRevision, &access.Paused, &access.AutoApproved, &access.BoundWakeLaunchSelector); err != nil {
			return nil, fmt.Errorf("read remote source: %w", err)
		}
		result = append(result, access)
	}
	return result, rows.Err()
}

// @nimi-authority: rule.nimi.runtime.remote-access.source-admission
func (store *RemoteAccessStore) ConfirmSource(ctx context.Context, scope RemoteAccessScope, registrationHandle string) error {
	if store == nil || store.kernel == nil {
		return ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return err
	}
	registration, err := store.kernel.registrations.GetActiveByHandle(ctx, registrationHandle)
	if err != nil {
		return err
	}
	if registration.SourceClass != SourceClassRemote {
		return ErrStateConflict
	}
	source, err := store.kernel.registrations.RemoteSource(ctx, registrationHandle)
	if err != nil {
		return err
	}
	if source.RealmEnvironmentID != scope.RealmEnvironmentID {
		return ErrStateConflict
	}
	// The existing relation is the exact reopen selector. Identity facts alone
	// cannot replace its retained subject with another registration.
	return store.confirmSource(ctx, store.kernel.db, scope, registrationHandle, source, ConfirmRegistrationOptions{})
}

type remoteSourceExecutor interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func (store *RemoteAccessStore) confirmSource(
	ctx context.Context,
	query remoteSourceExecutor,
	scope RemoteAccessScope,
	registrationHandle string,
	source RemoteSource,
	opts ConfirmRegistrationOptions,
) error {
	var result sql.Result
	var err error
	if opts.RejectPaused {
		// AD-03 atomic Paused veto: Tier-1 auto-admit MUST NEVER clear paused=1
		// set by Desktop Home or an approved remote manager.
		result, err = query.ExecContext(ctx, `INSERT INTO remote_source_access(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,client_id,registration_handle,approved_revision,paused,auto_approved,bound_wake_launch_selector)
			VALUES(?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,client_id)
			DO UPDATE SET approved_revision=excluded.approved_revision,
				auto_approved=excluded.auto_approved,
				bound_wake_launch_selector=excluded.bound_wake_launch_selector
			WHERE remote_source_access.registration_handle=excluded.registration_handle
			AND remote_source_access.approved_revision<=excluded.approved_revision
			AND remote_source_access.paused=0`,
			store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID,
			source.ClientID, registrationHandle, source.SourceRevision, opts.AutoApproved, opts.BoundWakeLaunchSelector)
	} else {
		result, err = query.ExecContext(ctx, `INSERT INTO remote_source_access(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,client_id,registration_handle,approved_revision,paused,auto_approved,bound_wake_launch_selector)
			VALUES(?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,client_id)
			DO UPDATE SET approved_revision=excluded.approved_revision,
				paused=0,
				auto_approved=excluded.auto_approved,
				bound_wake_launch_selector=excluded.bound_wake_launch_selector
			WHERE remote_source_access.registration_handle=excluded.registration_handle
			AND remote_source_access.approved_revision<=excluded.approved_revision`,
			store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID,
			source.ClientID, registrationHandle, source.SourceRevision, opts.AutoApproved, opts.BoundWakeLaunchSelector)
	}
	if err != nil {
		return fmt.Errorf("confirm remote source: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("confirm remote source result: %w", err)
	}
	if rows != 1 {
		return ErrStateConflict
	}
	return nil
}

// ConfirmRegistration publishes the source facts and the user's exact source
// relation in one existing-owner transaction. A failed approval cannot leave a
// changed generation or a half-created subject behind.
func (store *RemoteAccessStore) ConfirmRegistration(ctx context.Context, scope RemoteAccessScope, input RegisterRemoteInput) error {
	return store.ConfirmRegistrationWithOptions(ctx, scope, input, ConfirmRegistrationOptions{})
}

// ConfirmRegistrationWithOptions commits a remote source confirmation inside
// kernel.mu's SQLite transaction, enforcing the AD-03 atomic Paused veto when
// opts.RejectPaused is true and optional bound_wake_launch_selector binding.
func (store *RemoteAccessStore) ConfirmRegistrationWithOptions(
	ctx context.Context,
	scope RemoteAccessScope,
	input RegisterRemoteInput,
	opts ConfirmRegistrationOptions,
) error {
	if store == nil || store.kernel == nil || input.ExistingRegistrationHandle != "" || input.RealmEnvironmentID != scope.RealmEnvironmentID {
		return ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return err
	}
	hasTunnelAccess := false
	for _, domain := range input.RawDeclaration {
		if domain == "remote.tunnel" {
			hasTunnelAccess = true
			break
		}
	}
	if hasTunnelAccess {
		if opts.BoundWakeLaunchSelector == "" {
			return fmt.Errorf("remote.tunnel requires bound_wake_launch_selector: %w", ErrInvalidArgument)
		}
		if err := requireExactText("bound_wake_launch_selector", opts.BoundWakeLaunchSelector); err != nil {
			return err
		}
	} else if opts.BoundWakeLaunchSelector != "" {
		return fmt.Errorf("bound_wake_launch_selector is only permitted for remote.tunnel sources: %w", ErrInvalidArgument)
	}
	store.kernel.mu.Lock()
	defer store.kernel.mu.Unlock()
	tx, err := store.kernel.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin remote source confirmation: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if hasTunnelAccess {
		targetCanonical, loadErr := loadCanonicalByHandle(ctx, tx, opts.BoundWakeLaunchSelector)
		if loadErr != nil {
			if errors.Is(loadErr, ErrNotFound) {
				return fmt.Errorf("bound_wake_launch_selector does not match an active local installation: %w", ErrInvalidArgument)
			}
			return loadErr
		}
		if targetCanonical.State != RegistrationStateActive ||
			targetCanonical.SourceClass == SourceClassRemote ||
			targetCanonical.AppID != input.AppID {
			return fmt.Errorf("bound_wake_launch_selector must reference an active local installation of %s: %w", input.AppID, ErrInvalidArgument)
		}
		if _, bindErr := store.kernel.registrations.loadCurrentHostBinding(ctx, tx, opts.BoundWakeLaunchSelector); bindErr != nil {
			if errors.Is(bindErr, ErrRegistrationUnavailable) {
				return fmt.Errorf("bound_wake_launch_selector is unavailable on this host: %w", ErrInvalidArgument)
			}
			return bindErr
		}
	}
	var existingPaused bool
	var approvedRevision uint64
	err = tx.QueryRowContext(ctx, `SELECT registration_handle, paused, approved_revision FROM remote_source_access WHERE host_install_id=? AND local_os_user_scope=?
		AND realm_environment_id=? AND account_id=? AND binding_id=? AND client_id=?`, store.kernel.hostInstallID, store.kernel.anchor,
		scope.RealmEnvironmentID, scope.AccountID, scope.BindingID, input.ClientID).Scan(&input.ExistingRegistrationHandle, &existingPaused, &approvedRevision)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("read confirmed remote subject: %w", err)
	}
	// A repeated poll must not replace a manual approval or record a second grant.
	if err == nil && ((opts.RejectPaused && existingPaused) || (opts.AutoApproved && approvedRevision >= input.SourceRevision)) {
		return ErrStateConflict
	}
	registration, err := store.kernel.registrations.registerRemoteTx(ctx, tx, input)
	if err != nil {
		return err
	}
	source, err := readRemoteSource(ctx, tx, registration.RegistrationHandle)
	if err != nil {
		return err
	}
	if err = store.confirmSource(ctx, tx, scope, registration.RegistrationHandle, source, opts); err != nil {
		return err
	}
	if err = store.kernel.commitTransaction(tx); err != nil {
		return fmt.Errorf("commit remote source confirmation: %w", err)
	}
	return nil
}

func (store *RemoteAccessStore) SetPaused(ctx context.Context, scope RemoteAccessScope, clientID string, paused bool) error {
	if store == nil || store.kernel == nil {
		return ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return err
	}
	result, err := store.kernel.db.ExecContext(ctx, `UPDATE remote_source_access SET paused=?
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=? AND binding_id=? AND client_id=?`,
		paused, store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID, clientID)
	if err != nil {
		return fmt.Errorf("pause remote source: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("pause remote source result: %w", err)
	}
	if rows != 1 {
		return ErrNotFound
	}
	return nil
}

// SetSourceBoundWakeSelector binds a confirmed remote source to one exact
// committed installation launch_selector (registration_handle).
func (store *RemoteAccessStore) SetSourceBoundWakeSelector(ctx context.Context, scope RemoteAccessScope, clientID, launchSelector string) error {
	if store == nil || store.kernel == nil {
		return ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return err
	}
	if err := requireExactText("client_id", clientID); err != nil {
		return err
	}
	if launchSelector != "" {
		if err := requireExactText("launch_selector", launchSelector); err != nil {
			return err
		}
		reg, err := store.kernel.registrations.GetActiveByHandle(ctx, launchSelector)
		if err != nil {
			return err
		}
		if reg.SourceClass == SourceClassRemote {
			return ErrStateConflict
		}
	}
	result, err := store.kernel.db.ExecContext(ctx, `UPDATE remote_source_access SET bound_wake_launch_selector=?
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=? AND binding_id=? AND client_id=?`,
		launchSelector, store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID, clientID)
	if err != nil {
		return fmt.Errorf("bind remote source wake selector: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("bind remote source wake selector result: %w", err)
	}
	if rows != 1 {
		return ErrNotFound
	}
	return nil
}

// SetWakePolicy stores the Home-controlled per-installation remote wake opt-in
// bound to one exact committed installation launch_selector (default off).
func (store *RemoteAccessStore) SetWakePolicy(ctx context.Context, scope RemoteAccessScope, launchSelector string, allow bool) error {
	if store == nil || store.kernel == nil {
		return ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return err
	}
	if err := requireExactText("launch_selector", launchSelector); err != nil {
		return err
	}
	reg, err := store.kernel.registrations.GetActiveByHandle(ctx, launchSelector)
	if err != nil {
		return err
	}
	if (reg.SourceClass != SourceClassVerified && reg.SourceClass != SourceClassUserImported) || strings.TrimSpace(reg.AppID) == "" {
		return ErrStateConflict
	}
	_, err = store.kernel.db.ExecContext(ctx, `INSERT INTO remote_app_wake_policy(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,launch_selector,app_id,allow_remote_wake)
		VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(host_install_id,local_os_user_scope,realm_environment_id,account_id,binding_id,launch_selector)
		DO UPDATE SET app_id=excluded.app_id,allow_remote_wake=excluded.allow_remote_wake`,
		store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID,
		launchSelector, reg.AppID, allow)
	if err != nil {
		return fmt.Errorf("set remote wake policy: %w", err)
	}
	return nil
}

// WakePolicy reads the per-installation remote wake policy; absent entries
// default to AllowRemoteWake = false.
func (store *RemoteAccessStore) WakePolicy(ctx context.Context, scope RemoteAccessScope, launchSelector string) (RemoteWakePolicy, error) {
	if store == nil || store.kernel == nil {
		return RemoteWakePolicy{}, ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return RemoteWakePolicy{}, err
	}
	if err := requireExactText("launch_selector", launchSelector); err != nil {
		return RemoteWakePolicy{}, err
	}
	var policy RemoteWakePolicy
	err := store.kernel.db.QueryRowContext(ctx, `SELECT launch_selector, app_id, allow_remote_wake FROM remote_app_wake_policy
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=? AND binding_id=? AND launch_selector=?`,
		store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID, launchSelector).
		Scan(&policy.LaunchSelector, &policy.AppID, &policy.AllowRemoteWake)
	if errors.Is(err, sql.ErrNoRows) {
		return RemoteWakePolicy{LaunchSelector: launchSelector, AllowRemoteWake: false}, nil
	}
	if err != nil {
		return RemoteWakePolicy{}, fmt.Errorf("read remote wake policy: %w", err)
	}
	return policy, nil
}

func (store *RemoteAccessStore) WakePolicies(ctx context.Context, scope RemoteAccessScope) ([]RemoteWakePolicy, error) {
	if store == nil || store.kernel == nil {
		return nil, ErrInvalidArgument
	}
	if err := scope.validate(); err != nil {
		return nil, err
	}
	rows, err := store.kernel.db.QueryContext(ctx, `SELECT launch_selector, app_id, allow_remote_wake FROM remote_app_wake_policy
		WHERE host_install_id=? AND local_os_user_scope=? AND realm_environment_id=? AND account_id=? AND binding_id=? ORDER BY launch_selector`,
		store.kernel.hostInstallID, store.kernel.anchor, scope.RealmEnvironmentID, scope.AccountID, scope.BindingID)
	if err != nil {
		return nil, fmt.Errorf("list remote wake policies: %w", err)
	}
	defer func() { _ = rows.Close() }()
	result := []RemoteWakePolicy{}
	for rows.Next() {
		var policy RemoteWakePolicy
		if err := rows.Scan(&policy.LaunchSelector, &policy.AppID, &policy.AllowRemoteWake); err != nil {
			return nil, fmt.Errorf("read remote wake policy: %w", err)
		}
		result = append(result, policy)
	}
	return result, rows.Err()
}
