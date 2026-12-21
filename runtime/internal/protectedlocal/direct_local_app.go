package protectedlocal

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrDirectLocalAppLaunchUnavailable requires a newly prepared launch; an
// already consumed one-time witness must never be reused for a rebind.
var ErrDirectLocalAppLaunchUnavailable = errors.New("direct local-app launch is no longer prepared")

// DirectLocalAppPeer is the minimal native identity retained after a per-user
// local endpoint peer has been checked.
type DirectLocalAppPeer struct {
	OS  OperatingSystem
	PID uint32
	UID uint32
}

func (peer DirectLocalAppPeer) valid() bool {
	return (peer.OS == OSMacOS || peer.OS == OSWindows) && peer.PID != 0 && peer.UID != 0
}

// DirectLocalAppProcessWitness is captured from the kernel while the exact
// Desktop child is still start-suspended. The later socket peer must match the
// same start tuple, preventing PID reuse from inheriting a prepared launch.
type DirectLocalAppProcessWitness struct {
	PID            uint32
	ParentPID      uint32
	UID            uint32
	StartSeconds   uint64
	StartMicros    uint64
	ExecutablePath string
}

func (witness DirectLocalAppProcessWitness) valid() bool {
	return witness.PID != 0 && witness.ParentPID != 0 && witness.UID != 0 &&
		witness.StartSeconds != 0 && witness.StartMicros < 1_000_000 &&
		filepath.IsAbs(witness.ExecutablePath) &&
		witness.ExecutablePath == filepath.Clean(strings.TrimSpace(witness.ExecutablePath))
}

// DirectLocalAppLaunch is the one-time Runtime-owned association needed to
// join a Desktop-prepared launch to a native local-endpoint peer. It is
// in-memory only.
type DirectLocalAppLaunch struct {
	// Runtime retains the exact verified Desktop owner; this is never wire input.
	DesktopOwner                *Connection
	developmentRevoked          <-chan struct{}
	LaunchID                    Identifier
	RegistrationHandle          Identifier
	SupervisorRunID             Identifier
	SourceGeneration            uint64
	DeclarationGeneration       uint64
	DesktopPID                  uint32
	ExpectedUID                 uint32
	HostExecutablePath          string
	Process                     DirectLocalAppProcessWitness
	ExpiresAt                   time.Time
	BindDeadline                time.Time
	InstalledRegistrationHandle string
	InstalledTrustClass         LocalAppTrustClass
	InstalledProcess            ProcessTuple
}

func (launch DirectLocalAppLaunch) liveOwner() bool {
	select {
	case <-launch.developmentRevoked:
		return false
	default:
	}
	return launch.DesktopOwner.VerifiedDesktopTransport() || (launch.InstalledRegistrationHandle != "" && launch.DesktopOwner.InstalledSupervisorTransport())
}

func (launch DirectLocalAppLaunch) valid() bool {
	return launch.LaunchID != (Identifier{}) &&
		launch.RegistrationHandle != (Identifier{}) &&
		launch.SupervisorRunID != (Identifier{}) &&
		launch.SourceGeneration != 0 &&
		launch.DeclarationGeneration != 0 &&
		launch.DesktopPID != 0 &&
		launch.ExpectedUID != 0 &&
		filepath.IsAbs(launch.HostExecutablePath) &&
		launch.HostExecutablePath == filepath.Clean(strings.TrimSpace(launch.HostExecutablePath)) &&
		launch.Process.valid() && launch.Process.ParentPID == launch.DesktopPID &&
		launch.Process.UID == launch.ExpectedUID && launch.Process.ExecutablePath == launch.HostExecutablePath &&
		!launch.ExpiresAt.IsZero() &&
		(launch.InstalledRegistrationHandle == "" || launch.InstalledTrustClass.installed())
}

// DirectLocalAppLaunches owns the single common in-memory prepared-launch map
// used by per-user native peer adapters. It creates no durable launch, process,
// session, boot-epoch, or proof record.
type DirectLocalAppLaunches struct {
	mu                 sync.Mutex
	developmentRevoked chan struct{}
	now                func() time.Time
	byLaunch           map[Identifier]*DirectLocalAppLaunch
	byPID              map[uint32]*DirectLocalAppLaunch
}

func NewDirectLocalAppLaunches() *DirectLocalAppLaunches {
	return &DirectLocalAppLaunches{
		now:                time.Now,
		developmentRevoked: make(chan struct{}),
		byLaunch:           make(map[Identifier]*DirectLocalAppLaunch),
		byPID:              make(map[uint32]*DirectLocalAppLaunch),
	}
}

func (launches *DirectLocalAppLaunches) Prepare(
	desktopOwner *Connection,
	registrationHandle Identifier,
	supervisorRunID Identifier,
	sourceGeneration uint64,
	declarationGeneration uint64,
	desktopPID uint32,
	expectedUID uint32,
	hostExecutablePath string,
	expiresAt time.Time,
) (DirectLocalAppLaunch, error) {
	if !desktopOwner.VerifiedDesktopTransport() {
		return DirectLocalAppLaunch{}, fmt.Errorf("development launch requires verified Desktop")
	}
	return launches.prepare(desktopOwner, registrationHandle, supervisorRunID, sourceGeneration, declarationGeneration, desktopPID, expectedUID, hostExecutablePath, expiresAt, true)
}

func (launches *DirectLocalAppLaunches) PrepareInstalled(
	desktopOwner *Connection, registrationHandle, supervisorRunID Identifier,
	sourceGeneration, declarationGeneration uint64, desktopPID, expectedUID uint32,
	hostExecutablePath string, expiresAt time.Time,
) (DirectLocalAppLaunch, error) {
	return launches.prepare(desktopOwner, registrationHandle, supervisorRunID, sourceGeneration, declarationGeneration, desktopPID, expectedUID, hostExecutablePath, expiresAt, false)
}

func (launches *DirectLocalAppLaunches) prepare(
	desktopOwner *Connection, registrationHandle, supervisorRunID Identifier,
	sourceGeneration, declarationGeneration uint64, desktopPID, expectedUID uint32,
	hostExecutablePath string, expiresAt time.Time, development bool,
) (DirectLocalAppLaunch, error) {
	hostExecutablePath = filepath.Clean(strings.TrimSpace(hostExecutablePath))
	ownerPeer, ownerOK := desktopOwner.InstalledLaunchPeer()
	if launches == nil || !ownerOK || ownerPeer.PID != desktopPID || ownerPeer.UID != expectedUID || registrationHandle == (Identifier{}) || supervisorRunID == (Identifier{}) ||
		sourceGeneration == 0 || declarationGeneration == 0 || desktopPID == 0 || expectedUID == 0 ||
		!filepath.IsAbs(hostExecutablePath) || expiresAt.IsZero() {
		return DirectLocalAppLaunch{}, fmt.Errorf("complete direct local-app launch authority is required")
	}
	now := launches.now().UTC()
	expiresAt = expiresAt.UTC()
	if !now.Before(expiresAt) {
		return DirectLocalAppLaunch{}, fmt.Errorf("direct local-app launch deadline has expired")
	}
	launches.mu.Lock()
	defer launches.mu.Unlock()
	launches.removeExpiredLocked(now)
	for _, pending := range launches.byLaunch {
		if pending.RegistrationHandle != registrationHandle || pending.SupervisorRunID != supervisorRunID {
			continue
		}
		if (pending.developmentRevoked != nil) != development || pending.DesktopOwner != desktopOwner || pending.SourceGeneration != sourceGeneration || pending.DeclarationGeneration != declarationGeneration ||
			pending.DesktopPID != desktopPID || pending.ExpectedUID != expectedUID ||
			pending.HostExecutablePath != hostExecutablePath {
			return DirectLocalAppLaunch{}, fmt.Errorf("existing direct local-app launch no longer matches current authority")
		}
		if expiresAt.After(pending.ExpiresAt) {
			pending.ExpiresAt = expiresAt
		}
		return *pending, nil
	}
	launchID, err := readIdentifier(rand.Reader)
	if err != nil {
		return DirectLocalAppLaunch{}, fmt.Errorf("generate direct local-app launch identifier: %w", err)
	}
	launch := DirectLocalAppLaunch{
		DesktopOwner: desktopOwner,
		LaunchID:     launchID, RegistrationHandle: registrationHandle, SupervisorRunID: supervisorRunID,
		SourceGeneration: sourceGeneration, DeclarationGeneration: declarationGeneration,
		DesktopPID: desktopPID, ExpectedUID: expectedUID, HostExecutablePath: hostExecutablePath,
		ExpiresAt: expiresAt,
	}
	if development {
		launch.developmentRevoked = launches.developmentRevoked
	}
	launches.byLaunch[launchID] = &launch
	return launch, nil
}

func (launches *DirectLocalAppLaunches) Prepared(launchID Identifier) (DirectLocalAppLaunch, bool) {
	if launches == nil || launchID == (Identifier{}) {
		return DirectLocalAppLaunch{}, false
	}
	launches.mu.Lock()
	defer launches.mu.Unlock()
	launches.removeExpiredLocked(time.Now())
	pending := launches.byLaunch[launchID]
	if pending == nil {
		return DirectLocalAppLaunch{}, false
	}
	return *pending, true
}

func (launches *DirectLocalAppLaunches) Bind(
	launchID Identifier,
	process DirectLocalAppProcessWitness,
	desktopPID uint32,
	expectedUID uint32,
	bindDeadline time.Time,
) (time.Time, error) {
	if launches == nil || launchID == (Identifier{}) || !process.valid() || desktopPID == 0 ||
		expectedUID == 0 || bindDeadline.IsZero() {
		return time.Time{}, fmt.Errorf("complete direct local-app process binding is required")
	}
	now := launches.now().UTC()
	bindDeadline = bindDeadline.UTC()
	launches.mu.Lock()
	defer launches.mu.Unlock()
	launches.removeExpiredLocked(now)
	pending := launches.byLaunch[launchID]
	if pending == nil {
		return time.Time{}, ErrDirectLocalAppLaunchUnavailable
	}
	if pending.DesktopPID != desktopPID || pending.ExpectedUID != expectedUID ||
		process.ParentPID != desktopPID || process.UID != expectedUID ||
		process.ExecutablePath != pending.HostExecutablePath ||
		!now.Before(bindDeadline) || bindDeadline.After(pending.ExpiresAt) {
		return time.Time{}, fmt.Errorf("direct local-app launch does not admit this process")
	}
	if pending.Process.valid() {
		if pending.Process != process || launches.byPID[process.PID] != pending {
			return time.Time{}, fmt.Errorf("direct local-app process binding changed")
		}
		if bindDeadline.After(pending.BindDeadline) {
			pending.BindDeadline = bindDeadline
		}
		return pending.BindDeadline, nil
	}
	if launches.byPID[process.PID] != nil {
		return time.Time{}, fmt.Errorf("direct local-app process is already bound")
	}
	pending.Process = process
	pending.BindDeadline = bindDeadline
	launches.byPID[process.PID] = pending
	return bindDeadline, nil
}

// BindInstalled joins a separately verified installed process to the same
// native peer map. No development registration or Developer Mode is involved.
func (launches *DirectLocalAppLaunches) BindInstalled(launchID Identifier, policy InstalledAppProcessPolicy, process ProcessTuple, uid uint32, deadline time.Time) (time.Time, error) {
	if launches == nil || !policy.valid() || process.validate() != nil || process.ExecutableDigest != policy.HostExecutableDigest ||
		process.CanonicalExecutablePath != policy.HostExecutablePath || uid == 0 {
		return time.Time{}, fmt.Errorf("installed process binding is incomplete")
	}
	start, micros, err := installedProcessStart(process)
	if err != nil || start == 0 {
		return time.Time{}, fmt.Errorf("installed process creation marker is invalid")
	}
	witness := DirectLocalAppProcessWitness{PID: process.PID, ParentPID: policy.SupervisorProcess.PID, UID: uid,
		StartSeconds: start, StartMicros: micros, ExecutablePath: policy.HostExecutablePath}
	bound, err := launches.Bind(launchID, witness, policy.SupervisorProcess.PID, uid, deadline)
	if err != nil {
		return time.Time{}, err
	}
	launches.mu.Lock()
	defer launches.mu.Unlock()
	pending := launches.byLaunch[launchID]
	if pending == nil || policy.RegistrationHandle != "rar_v1_"+base64.RawURLEncoding.EncodeToString(pending.RegistrationHandle[:]) ||
		pending.SourceGeneration != policy.SourceGeneration || pending.DeclarationGeneration != policy.DeclarationGeneration {
		return time.Time{}, fmt.Errorf("installed launch generation changed")
	}
	pending.InstalledRegistrationHandle = policy.RegistrationHandle
	pending.InstalledTrustClass = policy.TrustClass
	pending.InstalledProcess = process
	return bound, nil
}

func installedProcessStart(process ProcessTuple) (uint64, uint64, error) {
	if process.OS == OSMacOS {
		var seconds, micros uint64
		_, err := fmt.Sscanf(process.CreationMarker, "macos-start:%d:%d", &seconds, &micros)
		if err != nil || seconds == 0 || micros >= 1_000_000 || process.CreationMarker != fmt.Sprintf("macos-start:%d:%d", seconds, micros) {
			return 0, 0, fmt.Errorf("invalid macOS installed process birth")
		}
		return seconds, micros, nil
	}
	seconds, err := strconv.ParseUint(process.CreationMarker, 16, 64)
	return seconds, 0, err
}

func (launches *DirectLocalAppLaunches) Bound(childPID uint32, uid uint32) (DirectLocalAppLaunch, bool) {
	if launches == nil || childPID == 0 || uid == 0 {
		return DirectLocalAppLaunch{}, false
	}
	now := launches.now().UTC()
	launches.mu.Lock()
	defer launches.mu.Unlock()
	launches.removeExpiredLocked(now)
	pending := launches.byPID[childPID]
	if pending == nil || pending.Process.PID != childPID || pending.ExpectedUID != uid ||
		pending.BindDeadline.IsZero() || !now.Before(pending.BindDeadline) || !pending.valid() {
		return DirectLocalAppLaunch{}, false
	}
	return *pending, true
}

func (launches *DirectLocalAppLaunches) Consume(childPID uint32, uid uint32) (DirectLocalAppLaunch, error) {
	if launches == nil || childPID == 0 || uid == 0 {
		return DirectLocalAppLaunch{}, fmt.Errorf("connected direct local-app peer is required")
	}
	now := launches.now().UTC()
	launches.mu.Lock()
	defer launches.mu.Unlock()
	launches.removeExpiredLocked(now)
	pending := launches.byPID[childPID]
	if pending == nil || pending.Process.PID != childPID || pending.ExpectedUID != uid ||
		pending.BindDeadline.IsZero() || !now.Before(pending.BindDeadline) || !pending.valid() {
		return DirectLocalAppLaunch{}, fmt.Errorf("connected direct local-app peer has no prepared launch")
	}
	delete(launches.byPID, childPID)
	delete(launches.byLaunch, pending.LaunchID)
	return *pending, nil
}

// Consumed development launches carry the same signal into their first
// session. Installed launches are independent even before BindInstalled.
func (launches *DirectLocalAppLaunches) RevokeDevelopment() {
	launches.mu.Lock()
	defer launches.mu.Unlock()
	close(launches.developmentRevoked)
	launches.developmentRevoked = make(chan struct{})
	for id, pending := range launches.byLaunch {
		if pending.developmentRevoked != nil {
			delete(launches.byLaunch, id)
			delete(launches.byPID, pending.Process.PID)
		}
	}
}

func (launches *DirectLocalAppLaunches) Revoke(launchID Identifier) {
	if launches == nil || launchID == (Identifier{}) {
		return
	}
	launches.mu.Lock()
	defer launches.mu.Unlock()
	pending := launches.byLaunch[launchID]
	if pending == nil {
		return
	}
	delete(launches.byLaunch, launchID)
	if pending.Process.PID != 0 {
		delete(launches.byPID, pending.Process.PID)
	}
}

func (launches *DirectLocalAppLaunches) RevokeRun(registrationHandle Identifier, supervisorRunID Identifier) {
	if launches == nil || registrationHandle == (Identifier{}) || supervisorRunID == (Identifier{}) {
		return
	}
	launches.mu.Lock()
	defer launches.mu.Unlock()
	for launchID, pending := range launches.byLaunch {
		if pending.RegistrationHandle != registrationHandle || pending.SupervisorRunID != supervisorRunID {
			continue
		}
		delete(launches.byLaunch, launchID)
		if pending.Process.PID != 0 {
			delete(launches.byPID, pending.Process.PID)
		}
	}
}

func (launches *DirectLocalAppLaunches) RevokeRegistration(registrationHandle Identifier) {
	if launches == nil || registrationHandle == (Identifier{}) {
		return
	}
	launches.mu.Lock()
	defer launches.mu.Unlock()
	for launchID, pending := range launches.byLaunch {
		if pending.RegistrationHandle != registrationHandle {
			continue
		}
		delete(launches.byLaunch, launchID)
		if pending.Process.PID != 0 {
			delete(launches.byPID, pending.Process.PID)
		}
	}
}

func (launches *DirectLocalAppLaunches) removeExpiredLocked(now time.Time) {
	for launchID, pending := range launches.byLaunch {
		deadline := pending.ExpiresAt
		if !pending.BindDeadline.IsZero() && pending.BindDeadline.Before(deadline) {
			deadline = pending.BindDeadline
		}
		if now.Before(deadline) {
			continue
		}
		delete(launches.byLaunch, launchID)
		if pending.Process.PID != 0 {
			delete(launches.byPID, pending.Process.PID)
		}
	}
}
