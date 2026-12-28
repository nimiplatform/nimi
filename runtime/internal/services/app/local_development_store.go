package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	_ "modernc.org/sqlite"
)

const (
	localDevelopmentLaunchTTL      = 30 * time.Second
	localDevelopmentProcessBindTTL = 10 * time.Second
)

var (
	errLocalDevelopmentInvalid         = errors.New("local-development input is invalid")
	errLocalDevelopmentProjectChanged  = errors.New("local-development source changed")
	errLocalDevelopmentProjectUnstable = errors.New("local-development source changed during observation")
	errLocalDevelopmentLaunchMismatch  = errors.New("local-development launch binding mismatch")
	errLocalDevelopmentLaunchExpired   = errors.New("local-development launch expired")
	errLocalDevelopmentSessionRevoked  = errors.New("local-development protected access unavailable")
	errLocalDevelopmentProcessMismatch = errors.New("local-development process binding changed")
)

type localDevelopmentProjectSnapshot struct {
	DeclaredAISlotIDs     []string
	AppID                 string
	DisplayName           string
	ProjectRoot           string
	ManifestPath          string
	ShellKind             runtimev1.LocalDevelopmentShellKind
	ManagedWeb            bool
	RawAppAccess          []string
	ActivatedDomains      []string
	SourceGeneration      uint64
	DeclarationGeneration uint64
}

type localDevelopmentMode struct {
	Enabled  bool
	Revision uint64
}

type localDevelopmentLaunchRequest struct {
	DesktopOwner       *protectedlocal.Connection
	RegistrationHandle protectedlocal.Identifier
	SupervisorRunID    protectedlocal.Identifier
	Project            localDevelopmentProjectSnapshot
	HostExecutable     string
	ExpectedHostDigest protectedlocal.Identifier
}

type localDevelopmentLaunchTicket struct {
	DesktopOwner       *protectedlocal.Connection
	LaunchID           protectedlocal.Identifier
	RegistrationHandle protectedlocal.Identifier
	SupervisorRunID    protectedlocal.Identifier
	Project            localDevelopmentProjectSnapshot
	HostExecutable     string
	ExpectedHostDigest protectedlocal.Identifier
	Process            protectedlocal.ProcessTuple
	ExpiresAt          time.Time
	BindDeadline       time.Time
}

type localDevelopmentStore struct {
	// Mode changes include revoking launch, Web run and session admission.
	// Only publication needs this lock, not project or process observation.
	admissionMu   sync.RWMutex
	db            *sql.DB
	directPeer    bool
	random        io.Reader
	now           func() time.Time
	retainProcess func(context.Context, *protectedlocal.LocalAppConnection) (protectedlocal.DesktopProcessLiveness, error)
	mu            sync.Mutex
	launches      map[protectedlocal.Identifier]localDevelopmentLaunchTicket
	supervised    map[localAppSessionLaunchBinding]*developmentProcess
	closed        chan struct{}
}

type LocalDevelopmentStore = localDevelopmentStore

func openLocalDevelopmentStore(path string, bootEpoch protectedlocal.Identifier) (*localDevelopmentStore, error) {
	if bootEpoch == (protectedlocal.Identifier{}) {
		return nil, errLocalDevelopmentInvalid
	}
	return openLocalDevelopmentStoreWithMode(path, false)
}

func openDirectLocalDevelopmentStore(path string) (*localDevelopmentStore, error) {
	return openLocalDevelopmentStoreWithMode(path, true)
}

func openLocalDevelopmentStoreWithMode(path string, direct bool) (*localDevelopmentStore, error) {
	cleaned := filepath.Clean(strings.TrimSpace(path))
	if !filepath.IsAbs(cleaned) || filepath.Base(cleaned) != "local-development.db" {
		return nil, fmt.Errorf("%w: fixed absolute local-development.db path is required", errLocalDevelopmentInvalid)
	}
	dsn := runtimepersistence.SQLiteFileURI(cleaned, "_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)&_pragma=busy_timeout(5000)")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open local-development technical store: %w", err)
	}
	db.SetMaxOpenConns(1)
	store := &localDevelopmentStore{db: db, directPeer: direct, random: rand.Reader, now: time.Now, launches: make(map[protectedlocal.Identifier]localDevelopmentLaunchTicket)}
	if err := store.initialize(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

func (store *localDevelopmentStore) initialize(ctx context.Context) error {
	if _, err := store.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS local_development_mode (
		singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
		enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
		revision INTEGER NOT NULL CHECK(revision > 0),
		updated_unix_nano INTEGER NOT NULL
	)`); err != nil {
		return fmt.Errorf("initialize local-development mode: %w", err)
	}
	_, err := store.db.ExecContext(ctx, `INSERT OR IGNORE INTO local_development_mode(singleton, enabled, revision, updated_unix_nano) VALUES (1, 0, 1, ?)`, store.now().UTC().UnixNano())
	return err
}

func (store *localDevelopmentStore) Close() error {
	if store == nil {
		return nil
	}
	store.mu.Lock()
	runs := store.supervised
	store.supervised = nil
	if store.closed == nil {
		store.closed = make(chan struct{})
	}
	select {
	case <-store.closed:
	default:
		close(store.closed)
	}
	store.mu.Unlock()
	for _, run := range runs {
		_ = run.live.Close()
	}
	if store.db == nil {
		return nil
	}
	return store.db.Close()
}

func (store *localDevelopmentStore) DeveloperMode(ctx context.Context) (localDevelopmentMode, error) {
	if store == nil || store.db == nil {
		return localDevelopmentMode{}, errLocalDevelopmentInvalid
	}
	var enabled int
	var revision uint64
	if err := store.db.QueryRowContext(ctx, `SELECT enabled, revision FROM local_development_mode WHERE singleton = 1`).Scan(&enabled, &revision); err != nil {
		return localDevelopmentMode{}, err
	}
	return localDevelopmentMode{Enabled: enabled == 1, Revision: revision}, nil
}

func (store *localDevelopmentStore) SetDeveloperMode(ctx context.Context, enabled bool) (localDevelopmentMode, error) {
	mode, _, err := store.SetDeveloperModeCommitted(ctx, enabled, func(_ localDevelopmentMode, write func() error) (bool, error) {
		if err := write(); err != nil {
			return false, err
		}
		return true, nil
	})
	return mode, err
}

// developerModeCommit performs write, possibly inside a bracket such as the
// owner's audit record, and reports whether write committed.
type developerModeCommit func(next localDevelopmentMode, write func() error) (written bool, err error)

// SetDeveloperModeCommitted switches developer mode through commit. When the
// mode write committed it returns the new mode and changed=true, even if
// commit also reports an error after the write (such as an unrecorded audit
// result); an unchanged request returns changed=false without a write.
func (store *localDevelopmentStore) SetDeveloperModeCommitted(ctx context.Context, enabled bool, commit developerModeCommit) (localDevelopmentMode, bool, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	mode, err := store.DeveloperMode(ctx)
	if err != nil {
		return localDevelopmentMode{}, false, err
	}
	if mode.Enabled == enabled {
		return mode, false, nil
	}
	next := localDevelopmentMode{Enabled: enabled, Revision: mode.Revision + 1}
	value := 0
	if enabled {
		value = 1
	}
	written, err := commit(next, func() error {
		_, err := store.db.ExecContext(ctx, `UPDATE local_development_mode SET enabled = ?, revision = ?, updated_unix_nano = ? WHERE singleton = 1`, value, next.Revision, store.now().UTC().UnixNano())
		return err
	})
	if !written {
		return localDevelopmentMode{}, false, err
	}
	if !enabled {
		store.launches = make(map[protectedlocal.Identifier]localDevelopmentLaunchTicket)
	}
	return next, true, err
}

func (store *localDevelopmentStore) RequireDeveloperMode(ctx context.Context) error {
	_, err := store.enabledDeveloperMode(ctx)
	return err
}

func (store *localDevelopmentStore) enabledDeveloperMode(ctx context.Context) (localDevelopmentMode, error) {
	mode, err := store.DeveloperMode(ctx)
	if err != nil {
		return localDevelopmentMode{}, err
	}
	if !mode.Enabled {
		return localDevelopmentMode{}, errLocalDevelopmentInvalid
	}
	return mode, nil
}

func (store *localDevelopmentStore) PrepareLaunch(_ context.Context, request localDevelopmentLaunchRequest) (localDevelopmentLaunchTicket, error) {
	if store == nil || request.RegistrationHandle == (protectedlocal.Identifier{}) || request.SupervisorRunID == (protectedlocal.Identifier{}) || request.ExpectedHostDigest == (protectedlocal.Identifier{}) || strings.TrimSpace(request.HostExecutable) == "" {
		return localDevelopmentLaunchTicket{}, errLocalDevelopmentInvalid
	}
	launchID, err := readLocalDevelopmentIdentifier(store.random)
	if err != nil {
		return localDevelopmentLaunchTicket{}, err
	}
	now := store.now().UTC()
	ticket := localDevelopmentLaunchTicket{DesktopOwner: request.DesktopOwner, LaunchID: launchID, RegistrationHandle: request.RegistrationHandle, SupervisorRunID: request.SupervisorRunID, Project: request.Project, HostExecutable: request.HostExecutable, ExpectedHostDigest: request.ExpectedHostDigest, ExpiresAt: now.Add(localDevelopmentLaunchTTL), BindDeadline: now.Add(localDevelopmentLaunchTTL)}
	store.mu.Lock()
	defer store.mu.Unlock()
	store.removeExpiredLocked(now)
	store.launches[launchID] = ticket
	return ticket, nil
}

func (store *localDevelopmentStore) PendingLaunchPolicy(_ context.Context, launchID protectedlocal.Identifier) (protectedlocal.LocalDevelopmentProcessPolicy, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	store.removeExpiredLocked(store.now().UTC())
	ticket, ok := store.launches[launchID]
	if !ok || ticket.Process.PID != 0 {
		return protectedlocal.LocalDevelopmentProcessPolicy{}, errLocalDevelopmentLaunchExpired
	}
	policy := protectedlocal.LocalDevelopmentProcessPolicy{
		ProjectRoot:           ticket.Project.ProjectRoot,
		HostExecutablePath:    ticket.HostExecutable,
		PlatformSharedCarrier: ticket.Project.ManagedWeb,
	}
	if !ticket.Project.ManagedWeb {
		policy.ProjectHostAliasPath = localDevelopmentProjectHostAliasPath(ticket.Project.ProjectRoot, ticket.Project.ShellKind)
	}
	return policy, nil
}

func (store *localDevelopmentStore) BindLaunch(_ context.Context, launchID protectedlocal.Identifier, process protectedlocal.ProcessTuple) (time.Time, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	now := store.now().UTC()
	store.removeExpiredLocked(now)
	ticket, ok := store.launches[launchID]
	if !ok || process.PID == 0 || process.ExecutableDigest != ticket.ExpectedHostDigest {
		return time.Time{}, errLocalDevelopmentLaunchMismatch
	}
	ticket.Process = process
	ticket.BindDeadline = now.Add(localDevelopmentProcessBindTTL)
	store.launches[launchID] = ticket
	return ticket.BindDeadline, nil
}

func (store *localDevelopmentStore) SessionLaunch(_ context.Context, launchID protectedlocal.Identifier, process protectedlocal.ProcessTuple) (localDevelopmentLaunchTicket, error) {
	if store == nil || launchID == (protectedlocal.Identifier{}) || process.PID == 0 {
		return localDevelopmentLaunchTicket{}, errLocalDevelopmentInvalid
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	ticket, ok := store.launches[launchID]
	if !ok || ticket.Process != process || !store.now().UTC().Before(ticket.ExpiresAt) {
		return localDevelopmentLaunchTicket{}, errLocalDevelopmentLaunchExpired
	}
	return ticket, nil
}

func (store *localDevelopmentStore) RevokeLaunch(_ context.Context, launchID protectedlocal.Identifier) error {
	store.mu.Lock()
	defer store.mu.Unlock()
	delete(store.launches, launchID)
	return nil
}

func (store *localDevelopmentStore) EndRun(_ context.Context, handle, runID protectedlocal.Identifier) error {
	store.mu.Lock()
	defer store.mu.Unlock()
	for launchID, ticket := range store.launches {
		if ticket.RegistrationHandle == handle && ticket.SupervisorRunID == runID {
			delete(store.launches, launchID)
		}
	}
	return nil
}

func (store *localDevelopmentStore) RevokeRegistration(handle protectedlocal.Identifier) {
	store.mu.Lock()
	defer store.mu.Unlock()
	for launchID, ticket := range store.launches {
		if ticket.RegistrationHandle == handle {
			delete(store.launches, launchID)
		}
	}
}

func (store *localDevelopmentStore) removeExpiredLocked(now time.Time) {
	for launchID, ticket := range store.launches {
		deadline := ticket.ExpiresAt
		if !ticket.BindDeadline.IsZero() && ticket.BindDeadline.Before(deadline) {
			deadline = ticket.BindDeadline
		}
		if !now.Before(deadline) {
			delete(store.launches, launchID)
		}
	}
}

func readLocalDevelopmentIdentifier(source io.Reader) (protectedlocal.Identifier, error) {
	var identifier protectedlocal.Identifier
	if source == nil {
		return identifier, errLocalDevelopmentInvalid
	}
	if _, err := io.ReadFull(source, identifier[:]); err != nil || identifier == (protectedlocal.Identifier{}) {
		return protectedlocal.Identifier{}, errLocalDevelopmentInvalid
	}
	return identifier, nil
}
