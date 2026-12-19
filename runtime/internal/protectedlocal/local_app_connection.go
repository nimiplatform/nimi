package protectedlocal

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
)

type LocalAppTrustClass string

const (
	LocalAppTrustLocalDevelopment LocalAppTrustClass = "local_development"
	LocalAppTrustBuiltIn          LocalAppTrustClass = "built_in"
	LocalAppTrustVerified         LocalAppTrustClass = "verified"
	LocalAppTrustUserImported     LocalAppTrustClass = "user_imported"
)

type VerifiedLocalAppLaunchPeer struct {
	LaunchID                    Identifier
	Process                     ProcessTuple
	RuntimeBootEpoch            Identifier
	ProcessLiveness             DesktopProcessLiveness
	TrustClass                  LocalAppTrustClass
	InstalledRegistrationHandle string
	SourceGeneration            uint64
	DeclarationGeneration       uint64
}

// LocalAppSessionHandle is Runtime-private technical session material for an
// admitted formal protected App. It is never serialized
// to Desktop, CLI, terminal, renderer, or app code.
type LocalAppSessionHandle struct {
	SessionID    Identifier
	SessionProof Identifier
}

func NewLocalAppSessionHandle(random io.Reader) (LocalAppSessionHandle, error) {
	sessionID, err := readIdentifier(random)
	if err != nil {
		return LocalAppSessionHandle{}, fmt.Errorf("generate local-app session identifier: %w", err)
	}
	sessionProof, err := readIdentifier(random)
	if err != nil {
		return LocalAppSessionHandle{}, fmt.Errorf("generate local-app session proof: %w", err)
	}
	return LocalAppSessionHandle{SessionID: sessionID, SessionProof: sessionProof}, nil
}

type LocalAppLaunchPeerVerifier interface {
	VerifyLocalAppLaunchPeer(context.Context) (VerifiedLocalAppLaunchPeer, error)
}

type staticLocalAppPeerVerifier struct{ peer VerifiedLocalAppLaunchPeer }

func (verifier staticLocalAppPeerVerifier) VerifyLocalAppLaunchPeer(context.Context) (VerifiedLocalAppLaunchPeer, error) {
	return verifier.peer, nil
}

type LocalAppConnection struct {
	launchID                       Identifier
	process                        ProcessTuple
	boot                           Identifier
	liveness                       DesktopProcessLiveness
	revalidateProcess              func(context.Context) error
	directPeer                     *DirectLocalAppPeer
	directLaunch                   *DirectLocalAppLaunch
	installedRegistrationHandle    string
	installedSourceGeneration      uint64
	installedDeclarationGeneration uint64
	trustClass                     LocalAppTrustClass
	live                           atomic.Bool
	done                           chan struct{}
	revokeMu                       sync.Mutex
	hooks                          []func()
	sessionMu                      sync.RWMutex
	session                        *LocalAppSessionHandle
	sessionInvalidated             *localAppSessionInvalidation
	sessionResources               map[string]func()
	directAuthorized               bool
}

type localAppSessionInvalidation struct {
	once sync.Once
	done chan struct{}
}

func newLocalAppSessionInvalidation() *localAppSessionInvalidation {
	return &localAppSessionInvalidation{done: make(chan struct{})}
}

func (invalidation *localAppSessionInvalidation) invalidate() {
	if invalidation != nil {
		invalidation.once.Do(func() { close(invalidation.done) })
	}
}

func EstablishLocalAppConnection(ctx context.Context, verifier LocalAppLaunchPeerVerifier) (*LocalAppConnection, error) {
	if ctx == nil || verifier == nil {
		return nil, fail(ReasonDesktopProcessVerificationUnavailable, false, "relaunch_app", fmt.Errorf("local-app launch verifier is required"))
	}
	peer, err := verifier.VerifyLocalAppLaunchPeer(ctx)
	if err != nil {
		return nil, err
	}
	if peer.LaunchID == (Identifier{}) || peer.RuntimeBootEpoch == (Identifier{}) || peer.ProcessLiveness == nil || !peer.TrustClass.valid() {
		return nil, fail(ReasonDesktopProcessVerificationUnavailable, false, "relaunch_app", fmt.Errorf("local-app launch peer is incomplete"))
	}
	livenessSignal := peer.ProcessLiveness.Revoked()
	if livenessSignal == nil {
		_ = peer.ProcessLiveness.Close()
		return nil, fail(ReasonDesktopProcessVerificationUnavailable, false, "relaunch_app", fmt.Errorf("local-app launch peer liveness is unavailable"))
	}
	if err := peer.Process.validate(); err != nil {
		_ = peer.ProcessLiveness.Close()
		return nil, fail(ReasonDesktopExecutableTrustFailed, false, "relaunch_app", fmt.Errorf("validate local-app process: %w", err))
	}
	connection := &LocalAppConnection{launchID: peer.LaunchID, process: peer.Process, boot: peer.RuntimeBootEpoch, liveness: peer.ProcessLiveness, trustClass: peer.TrustClass, done: make(chan struct{})}
	if peer.TrustClass == LocalAppTrustVerified || peer.TrustClass == LocalAppTrustUserImported {
		if peer.InstalledRegistrationHandle == "" || peer.SourceGeneration == 0 || peer.DeclarationGeneration == 0 {
			_ = peer.ProcessLiveness.Close()
			return nil, fmt.Errorf("verified installed peer registration is incomplete")
		}
		connection.installedRegistrationHandle = peer.InstalledRegistrationHandle
		connection.installedSourceGeneration = peer.SourceGeneration
		connection.installedDeclarationGeneration = peer.DeclarationGeneration
		// The installed run owns the retained process handle through End.
		// A lost pipe revokes access but must not discard its exit observation.
		connection.liveness = nil
	}
	connection.live.Store(true)
	go func() {
		select {
		case <-livenessSignal:
			connection.Revoke()
		case <-connection.done:
		}
	}()
	return connection, nil
}

// EstablishInstalledAppConnection binds an installed formal App registration
// to the already verified Desktop process lifetime. It carries only the opaque
// registration handle and process witness; declaration, Effective App Access,
// account, and exact operation admission remain ordinary session-kernel work.
// @nimi-authority: rule.nimi.runtime.protected-session.r023
func EstablishInstalledAppConnection(registrationHandle string, trustClass LocalAppTrustClass, launchID, runtimeBootEpoch Identifier, process ProcessTuple, ownerDone <-chan struct{}) (*LocalAppConnection, error) {
	if registrationHandle == "" || !trustClass.installed() || launchID == (Identifier{}) || runtimeBootEpoch == (Identifier{}) || ownerDone == nil {
		return nil, fmt.Errorf("installed local-app launch binding is incomplete")
	}
	if err := process.validate(); err != nil {
		return nil, fmt.Errorf("validate installed local-app process: %w", err)
	}
	connection := &LocalAppConnection{
		launchID: launchID, process: process, boot: runtimeBootEpoch,
		installedRegistrationHandle: registrationHandle, trustClass: trustClass,
		done: make(chan struct{}),
	}
	connection.live.Store(true)
	go func() {
		select {
		case <-ownerDone:
			connection.Revoke()
		case <-connection.done:
		}
	}()
	return connection, nil
}

// @nimi-authority: rule.nimi.runtime.protected-session.r017
func newDirectLocalAppConnection(peer DirectLocalAppPeer, launch DirectLocalAppLaunch, runtimeGeneration Identifier) (*LocalAppConnection, error) {
	if !peer.valid() || !launch.valid() || launch.Process.PID == 0 || launch.BindDeadline.IsZero() ||
		peer.PID != launch.Process.PID || peer.UID != launch.ExpectedUID || runtimeGeneration == (Identifier{}) ||
		launch.DesktopOwner == nil || !launch.liveOwner() {
		return nil, fail(ReasonDesktopProcessVerificationUnavailable, false, "relaunch_app", fmt.Errorf("direct local-app peer or launch is incomplete"))
	}
	directPeer := peer
	directLaunch := launch
	connection := &LocalAppConnection{
		launchID: launch.LaunchID, directPeer: &directPeer, directLaunch: &directLaunch,
		boot:       runtimeGeneration,
		trustClass: LocalAppTrustLocalDevelopment, done: make(chan struct{}),
	}
	if launch.InstalledRegistrationHandle != "" {
		if launch.InstalledProcess.validate() != nil || launch.InstalledProcess.PID != peer.PID {
			return nil, fmt.Errorf("verified installed direct peer is incomplete")
		}
		connection.trustClass = launch.InstalledTrustClass
		connection.process = launch.InstalledProcess
		connection.installedRegistrationHandle = launch.InstalledRegistrationHandle
		connection.installedSourceGeneration = launch.SourceGeneration
		connection.installedDeclarationGeneration = launch.DeclarationGeneration
	}
	connection.live.Store(true)
	// Consume removes the pending launch, not this owner relationship. Revoke
	// waits for the child's session lock, so an entered CommitSession drains
	// before Desktop owner replacement can complete. Closing the child first
	// removes only its subscription and never the owner's run hook.
	unsubscribe := launch.DesktopOwner.onRevoke(connection.Revoke)
	connection.OnRevoke(unsubscribe)
	if !connection.Live() {
		connection.Revoke()
		return nil, fail(ReasonDesktopProcessVerificationUnavailable, false, "relaunch_app", fmt.Errorf("direct local-app owner was revoked during connection admission"))
	}
	return connection, nil
}

func (connection *LocalAppConnection) LaunchID() Identifier {
	if connection == nil {
		return Identifier{}
	}
	return connection.launchID
}

func (connection *LocalAppConnection) Process() ProcessTuple {
	if connection == nil {
		return ProcessTuple{}
	}
	return connection.process
}

func (connection *LocalAppConnection) RuntimeBootEpoch() Identifier {
	if connection == nil {
		return Identifier{}
	}
	return connection.boot
}

func (connection *LocalAppConnection) DirectPeer() (DirectLocalAppPeer, bool) {
	if connection == nil || connection.directPeer == nil || !connection.Live() {
		return DirectLocalAppPeer{}, false
	}
	return *connection.directPeer, true
}

func (connection *LocalAppConnection) DirectLaunch() (DirectLocalAppLaunch, bool) {
	if connection == nil || connection.directLaunch == nil || !connection.Live() {
		return DirectLocalAppLaunch{}, false
	}
	return *connection.directLaunch, true
}

// ErrDirectProcessIdentityInvalid reports that revalidating a direct local-app
// peer or its desktop supervisor confirmed that process identity is no longer valid.
var ErrDirectProcessIdentityInvalid = errors.New("direct local-app process identity invalid")

// RetainDevelopmentProcess transfers the verified process observation to the
// supervisor. The App pipe can close before the Host exits. Its connection
// still listens for revocation but must no longer close the retained handle.
func (connection *LocalAppConnection) RetainDevelopmentProcess(ctx context.Context) (DesktopProcessLiveness, error) {
	if !connection.Live() || connection.trustClass != LocalAppTrustLocalDevelopment {
		return nil, fmt.Errorf("live development Host required")
	}
	if connection.directLaunch != nil {
		live, err := observeDirectDevelopmentProcess(ctx, connection)
		if err != nil {
			return nil, err
		}
		connection.watchProcessRevocation(live)
		return live, nil
	}
	connection.sessionMu.Lock()
	defer connection.sessionMu.Unlock()
	if !connection.Live() || connection.liveness == nil {
		return nil, fmt.Errorf("development Host observation unavailable")
	}
	live := connection.liveness
	connection.liveness = nil
	return live, nil
}

func (connection *LocalAppConnection) watchProcessRevocation(live DesktopProcessLiveness) {
	if connection == nil || live == nil {
		return
	}
	revoked := live.Revoked()
	if revoked == nil {
		return
	}
	select {
	case <-revoked:
		connection.Revoke()
		return
	case <-connection.done:
		return
	default:
	}
	go func() {
		select {
		case <-revoked:
			connection.Revoke()
		case <-connection.done:
		}
	}()
}

func (connection *LocalAppConnection) InstalledRegistrationHandle() (string, bool) {
	if connection == nil || !connection.Live() || !connection.trustClass.installed() || connection.installedRegistrationHandle == "" {
		return "", false
	}
	return connection.installedRegistrationHandle, true
}

func (connection *LocalAppConnection) InstalledLaunchGenerations() (uint64, uint64, bool) {
	if connection == nil || !connection.Live() || connection.installedSourceGeneration == 0 || connection.installedDeclarationGeneration == 0 {
		return 0, 0, false
	}
	return connection.installedSourceGeneration, connection.installedDeclarationGeneration, true
}

func (connection *LocalAppConnection) Live() bool {
	if connection == nil || !connection.live.Load() {
		return false
	}
	// Owner revocation closes admission immediately, even when an earlier
	// owner cleanup is still delaying this child's synchronous Revoke hook.
	return connection.directLaunch == nil || connection.directLaunch.liveOwner()
}

func (trustClass LocalAppTrustClass) valid() bool {
	return trustClass == LocalAppTrustLocalDevelopment || trustClass.installed()
}

func (trustClass LocalAppTrustClass) installed() bool {
	return trustClass == LocalAppTrustBuiltIn || trustClass == LocalAppTrustVerified || trustClass == LocalAppTrustUserImported
}

func (connection *LocalAppConnection) TrustClass() LocalAppTrustClass {
	if connection == nil {
		return ""
	}
	return connection.trustClass
}

func (connection *LocalAppConnection) Origin() OriginContext {
	if connection == nil || !connection.Live() || !connection.trustClass.valid() || connection.directPeer != nil {
		return OriginContext{}
	}
	roles := make(map[OriginRole]struct{}, 1)
	connection.sessionMu.RLock()
	if !connection.Live() {
		connection.sessionMu.RUnlock()
		return OriginContext{}
	}
	transport := TransportLocalAppBootstrap
	roles[RoleLocalAppProcess] = struct{}{}
	if connection.session != nil {
		transport = TransportLocalAppHost
		delete(roles, RoleLocalAppProcess)
		roles[RoleLocalAppSession] = struct{}{}
	}
	connection.sessionMu.RUnlock()
	return OriginContext{TransportClass: transport, roles: roles}
}

func (connection *LocalAppConnection) BindDirectAuthorization() error {
	if connection == nil || connection.directPeer == nil || connection.directLaunch == nil {
		return fmt.Errorf("direct local-app connection is unavailable")
	}
	connection.sessionMu.Lock()
	defer connection.sessionMu.Unlock()
	if !connection.Live() {
		return fmt.Errorf("direct local-app connection is revoked")
	}
	if connection.directAuthorized {
		return fmt.Errorf("direct local-app connection is already authorized")
	}
	connection.directAuthorized = true
	return nil
}

func (connection *LocalAppConnection) DirectAuthorizationBound() bool {
	if connection == nil || connection.directPeer == nil || connection.directLaunch == nil {
		return false
	}
	connection.sessionMu.RLock()
	defer connection.sessionMu.RUnlock()
	return connection.Live() && connection.directAuthorized
}

func (connection *LocalAppConnection) BootstrapAllowed() bool {
	if connection == nil || !connection.Live() {
		return false
	}
	if connection.directPeer != nil {
		connection.sessionMu.RLock()
		defer connection.sessionMu.RUnlock()
		return connection.Live() && connection.session == nil && !connection.directAuthorized
	}
	origin := connection.Origin()
	return origin.TransportClass == TransportLocalAppBootstrap && origin.HasRole(RoleLocalAppProcess)
}

func (connection *LocalAppConnection) ProtectedOperationAllowed() bool {
	if connection == nil || !connection.Live() {
		return false
	}
	if connection.directPeer != nil {
		connection.sessionMu.RLock()
		defer connection.sessionMu.RUnlock()
		return connection.Live() && (connection.session != nil || connection.directAuthorized)
	}
	origin := connection.Origin()
	return origin.TransportClass == TransportLocalAppHost && origin.HasRole(RoleLocalAppSession)
}

func (connection *LocalAppConnection) BindSession(handle LocalAppSessionHandle) error {
	if connection == nil || handle.SessionID == (Identifier{}) || handle.SessionProof == (Identifier{}) {
		return fmt.Errorf("local-app session handle is incomplete")
	}
	connection.sessionMu.Lock()
	defer connection.sessionMu.Unlock()
	if !connection.Live() {
		return fmt.Errorf("local-app connection is revoked")
	}
	if !connection.trustClass.valid() {
		return fmt.Errorf("local-app connection trust class is unavailable")
	}
	if connection.session != nil {
		return fmt.Errorf("local-app connection already has a session")
	}
	bound := handle
	connection.session = &bound
	connection.sessionInvalidated = newLocalAppSessionInvalidation()
	connection.sessionResources = make(map[string]func())
	if connection.directPeer != nil {
		connection.directAuthorized = true
	}
	return nil
}

func (connection *LocalAppConnection) Session() (LocalAppSessionHandle, bool) {
	if connection == nil || !connection.Live() || !connection.trustClass.valid() {
		return LocalAppSessionHandle{}, false
	}
	connection.sessionMu.RLock()
	defer connection.sessionMu.RUnlock()
	if connection.session == nil || !connection.Live() {
		return LocalAppSessionHandle{}, false
	}
	return *connection.session, true
}

// SessionInvalidated returns the exact current technical-session fence. The
// signal closes on rotation, expiry invalidation, or protected connection
// loss; it is never serialized outside Runtime.
func (connection *LocalAppConnection) SessionInvalidated(handle LocalAppSessionHandle) (<-chan struct{}, bool) {
	if connection == nil || handle.SessionID == (Identifier{}) || handle.SessionProof == (Identifier{}) {
		return nil, false
	}
	connection.sessionMu.RLock()
	defer connection.sessionMu.RUnlock()
	if !connection.Live() || connection.session == nil || *connection.session != handle || connection.sessionInvalidated == nil {
		return nil, false
	}
	return connection.sessionInvalidated.done, true
}

// @nimi-authority: rule.nimi.runtime.integration.final-publication
// CommitSession serializes a short owner publication with rotation, explicit
// invalidation and connection revocation. The caller must first perform exact
// protected admission; this private fence grants no operation or resource right.
// The callback must not reacquire sessionMu or perform network or large IO.
func (connection *LocalAppConnection) CommitSession(sessionID Identifier, commit func() error) error {
	if connection == nil || sessionID == (Identifier{}) || commit == nil {
		return fmt.Errorf("local-app publication session is unavailable")
	}
	connection.sessionMu.RLock()
	defer connection.sessionMu.RUnlock()
	if !connection.Live() || connection.session == nil || connection.session.SessionID != sessionID || connection.sessionInvalidated == nil {
		return fmt.Errorf("local-app publication session is unavailable")
	}
	select {
	case <-connection.sessionInvalidated.done:
		return fmt.Errorf("local-app publication session is invalidated")
	default:
	}
	return commit()
}

// InvalidateSession closes the current technical-session fence without
// terminating the still-verified Host connection. Explicit rebinding may
// subsequently install a fresh session after complete owner revalidation.
func (connection *LocalAppConnection) InvalidateSession(handle LocalAppSessionHandle) bool {
	if connection == nil || handle.SessionID == (Identifier{}) || handle.SessionProof == (Identifier{}) {
		return false
	}
	connection.sessionMu.Lock()
	if !connection.live.Load() || connection.session == nil || *connection.session != handle {
		connection.sessionMu.Unlock()
		return false
	}
	invalidation := connection.sessionInvalidated
	resources := make([]func(), 0, len(connection.sessionResources))
	for _, cleanup := range connection.sessionResources {
		resources = append(resources, cleanup)
	}
	connection.sessionResources = make(map[string]func())
	// Close before releasing the resource lock so no old-scope resource can
	// attach between removal and invalidation.
	invalidation.invalidate()
	connection.sessionMu.Unlock()
	for _, cleanup := range resources {
		cleanup()
	}
	return true
}

// BindSessionResource attaches one exact Runtime-owned realtime resource to
// the current technical session. Rotation/revocation fences later access and
// runs cleanup without affecting resources owned by another session.
func (connection *LocalAppConnection) BindSessionResource(handle LocalAppSessionHandle, key string, cleanup func()) bool {
	if connection == nil || handle.SessionID == (Identifier{}) || handle.SessionProof == (Identifier{}) || key == "" || cleanup == nil {
		return false
	}
	connection.sessionMu.Lock()
	defer connection.sessionMu.Unlock()
	if !connection.Live() || connection.session == nil || *connection.session != handle || connection.sessionInvalidated == nil {
		return false
	}
	select {
	case <-connection.sessionInvalidated.done:
		return false
	default:
	}
	if connection.sessionResources == nil {
		connection.sessionResources = make(map[string]func())
	}
	if _, exists := connection.sessionResources[key]; exists {
		return false
	}
	connection.sessionResources[key] = cleanup
	return true
}

func (connection *LocalAppConnection) SessionOwnsResource(handle LocalAppSessionHandle, key string) bool {
	if connection == nil || key == "" {
		return false
	}
	connection.sessionMu.RLock()
	defer connection.sessionMu.RUnlock()
	if !connection.Live() || connection.session == nil || *connection.session != handle || connection.sessionInvalidated == nil {
		return false
	}
	select {
	case <-connection.sessionInvalidated.done:
		return false
	default:
	}
	_, ok := connection.sessionResources[key]
	return ok
}

func (connection *LocalAppConnection) ReleaseSessionResource(handle LocalAppSessionHandle, key string) {
	if connection == nil || key == "" {
		return
	}
	connection.sessionMu.Lock()
	if connection.session != nil && *connection.session == handle {
		delete(connection.sessionResources, key)
	}
	connection.sessionMu.Unlock()
}

func (connection *LocalAppConnection) RotateSession(previous LocalAppSessionHandle, next LocalAppSessionHandle) error {
	if connection == nil || previous.SessionID == (Identifier{}) || previous.SessionProof == (Identifier{}) || next.SessionID == (Identifier{}) || next.SessionProof == (Identifier{}) {
		return fmt.Errorf("local-app session rotation handles are incomplete")
	}
	connection.sessionMu.Lock()
	if !connection.Live() || !connection.trustClass.valid() || connection.session == nil || *connection.session != previous {
		connection.sessionMu.Unlock()
		return fmt.Errorf("local-app session rotation lost its exact connection binding")
	}
	previousInvalidation := connection.sessionInvalidated
	resources := make([]func(), 0, len(connection.sessionResources))
	for _, cleanup := range connection.sessionResources {
		resources = append(resources, cleanup)
	}
	rotated := next
	connection.session = &rotated
	connection.sessionInvalidated = newLocalAppSessionInvalidation()
	connection.sessionResources = make(map[string]func())
	connection.sessionMu.Unlock()
	previousInvalidation.invalidate()
	for _, cleanup := range resources {
		cleanup()
	}
	return nil
}

func (connection *LocalAppConnection) Revoke() {
	if connection == nil {
		return
	}
	connection.sessionMu.Lock()
	if !connection.live.CompareAndSwap(true, false) {
		connection.sessionMu.Unlock()
		return
	}
	close(connection.done)
	sessionInvalidation := connection.sessionInvalidated
	resources := make([]func(), 0, len(connection.sessionResources))
	for _, cleanup := range connection.sessionResources {
		resources = append(resources, cleanup)
	}
	connection.session = nil
	connection.sessionInvalidated = nil
	connection.sessionResources = nil
	connection.directAuthorized = false
	sessionInvalidation.invalidate()
	connection.sessionMu.Unlock()
	if connection.liveness != nil {
		_ = connection.liveness.Close()
	}
	connection.revokeMu.Lock()
	hooks := append([]func(){}, connection.hooks...)
	connection.hooks = nil
	connection.revokeMu.Unlock()
	for _, hook := range hooks {
		hook()
	}
	for _, cleanup := range resources {
		cleanup()
	}
}

// OnRevoke binds Runtime-owned session revocation to the verified process
// lifetime. A hook registered after revocation runs synchronously.
func (connection *LocalAppConnection) OnRevoke(hook func()) {
	if connection == nil || hook == nil {
		return
	}
	connection.revokeMu.Lock()
	if !connection.live.Load() {
		connection.revokeMu.Unlock()
		hook()
		return
	}
	connection.hooks = append(connection.hooks, hook)
	connection.revokeMu.Unlock()
}

type localAppConnectionContextKey struct{}

func ContextWithLocalAppConnection(ctx context.Context, connection *LocalAppConnection) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, localAppConnectionContextKey{}, connection)
}

func LocalAppConnectionFromContext(ctx context.Context) (*LocalAppConnection, bool) {
	if ctx == nil {
		return nil, false
	}
	connection, ok := ctx.Value(localAppConnectionContextKey{}).(*LocalAppConnection)
	return connection, ok && connection != nil && connection.Live()
}
