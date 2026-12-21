package protectedlocal

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDirectLocalAppLaunchIsIdempotentAndPIDReuseSafe(t *testing.T) {
	launches := NewDirectLocalAppLaunches()
	owner := directLocalAppTestDesktop(t, 41, 501)
	registration := Identifier{1}
	run := Identifier{2}
	hostExecutable := filepath.Join(os.TempDir(), "Nimi", "Host")
	expires := time.Now().Add(time.Minute)
	first, err := launches.Prepare(owner, registration, run, 3, 4, 41, 501, hostExecutable, expires)
	if err != nil {
		t.Fatal(err)
	}
	second, err := launches.Prepare(owner, registration, run, 3, 4, 41, 501, hostExecutable, expires)
	if err != nil {
		t.Fatal(err)
	}
	foreignOwner := directLocalAppTestDesktop(t, 41, 501)
	if _, err := launches.Prepare(foreignOwner, registration, run, 3, 4, 41, 501, hostExecutable, expires); err == nil {
		t.Fatal("same PID and run id replaced exact Desktop owner")
	}
	if second.LaunchID != first.LaunchID {
		t.Fatal("same supervisor run minted a second pending launch")
	}
	if _, err := launches.Prepare(owner, registration, run, 5, 4, 41, 501, hostExecutable, expires); err == nil {
		t.Fatal("changed authority reused an existing supervisor run")
	}
	witness := DirectLocalAppProcessWitness{
		PID: 52, ParentPID: 41, UID: 501,
		StartSeconds: 6, StartMicros: 7, ExecutablePath: hostExecutable,
	}
	deadline := time.Now().Add(10 * time.Second)
	if _, err := launches.Bind(first.LaunchID, witness, 41, 501, deadline); err != nil {
		t.Fatal(err)
	}
	renewedExpiry := expires.Add(time.Minute)
	renewed, err := launches.Prepare(owner, registration, run, 3, 4, 41, 501, hostExecutable, renewedExpiry)
	if err != nil {
		t.Fatal(err)
	}
	if !renewed.ExpiresAt.Equal(renewedExpiry) {
		t.Fatalf("renewed expiry = %v, want %v", renewed.ExpiresAt, renewedExpiry)
	}
	renewedDeadline := deadline.Add(5 * time.Second)
	if got, err := launches.Bind(first.LaunchID, witness, 41, 501, renewedDeadline); err != nil {
		t.Fatal(err)
	} else if !got.Equal(renewedDeadline) {
		t.Fatalf("renewed bind deadline = %v, want %v", got, renewedDeadline)
	}
	reused := witness
	reused.StartMicros++
	if _, err := launches.Bind(first.LaunchID, reused, 41, 501, deadline); err == nil {
		t.Fatal("PID reuse changed the process-start witness")
	}
	if _, err := launches.Consume(witness.PID, 502); err == nil {
		t.Fatal("wrong uid consumed a prepared launch")
	}
	consumed, err := launches.Consume(witness.PID, witness.UID)
	if err != nil {
		t.Fatal(err)
	}
	if consumed.DesktopOwner != owner {
		t.Fatal("consumed launch lost exact Desktop owner")
	}
	if consumed.Process != witness {
		t.Fatalf("consumed witness = %+v, want %+v", consumed.Process, witness)
	}
	runtimeGeneration := Identifier{3}
	connection, err := newDirectLocalAppConnection(DirectLocalAppPeer{
		OS: OSMacOS, PID: witness.PID, UID: witness.UID,
	}, consumed, runtimeGeneration)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(connection.Revoke)
	if retained, ok := connection.DirectLaunch(); !ok || retained.DesktopOwner != owner {
		t.Fatal("native connection lost exact launch owner")
	}
	if connection.RuntimeBootEpoch() != runtimeGeneration {
		t.Fatal("direct local-App connection omitted the Runtime generation")
	}
	if _, err := launches.Consume(witness.PID, witness.UID); err == nil {
		t.Fatal("one-time launch was replayed")
	}
}

func TestDirectLocalAppRebindAfterConsumptionRequiresFreshLaunch(t *testing.T) {
	launches := NewDirectLocalAppLaunches()
	owner := directLocalAppTestDesktop(t, 41, 501)
	executable := filepath.Join(t.TempDir(), "host.exe")
	witness := DirectLocalAppProcessWitness{PID: 52, ParentPID: 41, UID: 501, StartSeconds: 6, ExecutablePath: executable}
	prepare := func() DirectLocalAppLaunch {
		t.Helper()
		launch, err := launches.Prepare(owner, Identifier{1}, Identifier{2}, 3, 4, 41, 501, executable, time.Now().Add(time.Minute))
		if err != nil {
			t.Fatal(err)
		}
		return launch
	}
	initial := prepare()
	deadline := time.Now().Add(10 * time.Second)
	if _, err := launches.Bind(initial.LaunchID, witness, 41, 501, deadline); err != nil {
		t.Fatal(err)
	}
	refresh := prepare()
	if _, err := launches.Consume(witness.PID, witness.UID); err != nil {
		t.Fatal(err)
	}
	if _, err := launches.Bind(refresh.LaunchID, witness, 41, 501, deadline); !errors.Is(err, ErrDirectLocalAppLaunchUnavailable) {
		t.Fatalf("consumed refresh must require a fresh launch, got %v", err)
	}
	fresh := prepare()
	if fresh.LaunchID == initial.LaunchID {
		t.Fatal("fresh preparation reused the consumed witness")
	}
	wrongParent := witness
	wrongParent.ParentPID++
	if _, err := launches.Bind(fresh.LaunchID, wrongParent, 41, 501, deadline); err == nil || errors.Is(err, ErrDirectLocalAppLaunchUnavailable) {
		t.Fatalf("identity mismatch must not be classified as an unavailable launch, got %v", err)
	}
	if _, err := launches.Bind(fresh.LaunchID, witness, 41, 501, deadline); err != nil {
		t.Fatal(err)
	}
	if _, err := launches.Consume(witness.PID, witness.UID); err != nil {
		t.Fatal(err)
	}
	if _, err := launches.Consume(witness.PID, witness.UID); err == nil {
		t.Fatal("fresh launch allowed a replay")
	}
}

func TestDirectDevelopmentRevocationCoversPendingBoundAndConsumedLaunches(t *testing.T) {
	launches := NewDirectLocalAppLaunches()
	owner := directLocalAppTestDesktop(t, 41, 501)
	host := filepath.Join(t.TempDir(), "Host")
	prepare := func(run byte) DirectLocalAppLaunch {
		pending, err := launches.Prepare(owner, Identifier{1}, Identifier{run}, 3, 4, 41, 501, host, time.Now().Add(time.Minute))
		if err != nil {
			t.Fatal(err)
		}
		return pending
	}
	pending, bound := prepare(2), prepare(3)
	witness := DirectLocalAppProcessWitness{PID: 42, ParentPID: 41, UID: 501, StartSeconds: 6, ExecutablePath: host}
	if _, err := launches.Bind(bound.LaunchID, witness, 41, 501, time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	peer, consumed := consumeDirectOwnerTestLaunch(t, launches, owner, Identifier{1}, Identifier{4}, 43, host)
	connection, err := newDirectLocalAppConnection(peer, consumed, Identifier{5})
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Revoke()
	launches.RevokeDevelopment()
	if _, ok := launches.Prepared(pending.LaunchID); ok {
		t.Fatal("pending development launch survived disable")
	}
	if _, err := launches.Consume(42, 501); err == nil {
		t.Fatal("bound development launch survived disable")
	}
	fresh := prepare(2)
	if fresh.LaunchID == pending.LaunchID || !fresh.liveOwner() {
		t.Fatal("new development run did not receive a fresh launch")
	}
	if _, err := newDirectLocalAppConnection(peer, consumed, Identifier{6}); err == nil {
		t.Fatal("consumed development launch admitted after re-enable")
	}
	if err := connection.BindSession(LocalAppSessionHandle{SessionID: Identifier{7}, SessionProof: Identifier{8}}); err == nil {
		t.Fatal("connected Host opened its first session after re-enable")
	}
}

func TestDirectInstalledBindingPreservesSourceGenerationsAndOneUse(t *testing.T) {
	for _, trustClass := range []LocalAppTrustClass{LocalAppTrustVerified, LocalAppTrustUserImported} {
		t.Run(string(trustClass), func(t *testing.T) {
			launches := NewDirectLocalAppLaunches()
			registration := Identifier{11}
			handle := "rar_v1_" + base64.RawURLEncoding.EncodeToString(registration[:])
			executable := filepath.Join(os.TempDir(), "installed", "app.exe")
			parent := localAppRegistryProcess(7101, 0x72)
			owner := directLocalAppTestDesktop(t, parent.PID, 1)
			process := localAppRegistryProcess(7102, 0x73)
			process.CreationMarker = "1234"
			process.CanonicalExecutablePath = executable
			policy := InstalledAppProcessPolicy{RegistrationHandle: handle, TrustClass: trustClass, SourceGeneration: 3, DeclarationGeneration: 4,
				HostExecutablePath: executable, HostExecutableDigest: process.ExecutableDigest, ExecutionProfileRef: "windows-user-mode-as-invoker-v1", SupervisorProcess: parent}
			prepared, err := launches.PrepareInstalled(owner, registration, Identifier{12}, 3, 4, parent.PID, 1, executable, time.Now().Add(time.Minute))
			if err != nil {
				t.Fatal(err)
			}
			launches.RevokeDevelopment()
			wrong := process
			wrong.ExecutableDigest = Identifier{13}
			if _, err := launches.BindInstalled(prepared.LaunchID, policy, wrong, 1, time.Now().Add(time.Second)); err == nil {
				t.Fatal("mismatched installed executable bound")
			}
			if _, err := launches.BindInstalled(prepared.LaunchID, policy, process, 1, time.Now().Add(time.Second)); err != nil {
				t.Fatal(err)
			}
			launches.RevokeDevelopment()
			bound, err := launches.Consume(process.PID, 1)
			if err != nil {
				t.Fatal(err)
			}
			connection, err := newDirectLocalAppConnection(DirectLocalAppPeer{OS: OSWindows, PID: process.PID, UID: 1}, bound, Identifier{14})
			if err != nil {
				t.Fatal(err)
			}
			defer connection.Revoke()
			actual, ok := connection.InstalledRegistrationHandle()
			if !ok || actual != handle || connection.TrustClass() != trustClass || connection.Process() != process {
				t.Fatal("installed binding became development or lost exact process")
			}
			source, declaration, ok := connection.InstalledLaunchGenerations()
			if !ok || source != 3 || declaration != 4 {
				t.Fatal("installed generations were lost")
			}
			if _, err := launches.Consume(process.PID, 1); err == nil {
				t.Fatal("installed peer replay succeeded")
			}
		})
	}
}

func TestDirectLocalAppLaunchRenewsAfterConsumeAndExpiry(t *testing.T) {
	launches := NewDirectLocalAppLaunches()
	owner := directLocalAppTestDesktop(t, 41, 501)
	now := time.Now().UTC()
	launches.now = func() time.Time { return now }
	registration := Identifier{1}
	run := Identifier{2}
	hostExecutable := filepath.Join(os.TempDir(), "Nimi", "Host")
	witness := DirectLocalAppProcessWitness{
		PID: 52, ParentPID: 41, UID: 501,
		StartSeconds: 6, StartMicros: 7, ExecutablePath: hostExecutable,
	}
	prepareAndBind := func() (DirectLocalAppLaunch, error) {
		launch, err := launches.Prepare(owner, registration, run, 3, 4, 41, 501, hostExecutable, now.Add(30*time.Second))
		if err != nil {
			return DirectLocalAppLaunch{}, err
		}
		if _, err := launches.Bind(launch.LaunchID, witness, 41, 501, now.Add(10*time.Second)); err != nil {
			return DirectLocalAppLaunch{}, err
		}
		return launch, nil
	}

	// First Runtime loss and rebind: the still-running Host consumes its
	// one-shot witness.
	first, err := prepareAndBind()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := launches.Consume(witness.PID, witness.UID); err != nil {
		t.Fatal(err)
	}

	// Consecutive loss on the same Host: renewal mints a fresh one-shot launch
	// and the same verified process binds and consumes again.
	second, err := prepareAndBind()
	if err != nil {
		t.Fatalf("same-Host renewal failed: %v", err)
	}
	if second.LaunchID == first.LaunchID {
		t.Fatal("renewal reused a consumed one-shot launch")
	}
	if _, err := launches.Consume(witness.PID, witness.UID); err != nil {
		t.Fatal(err)
	}

	// Abrupt crash-style loss: the witness is never consumed and expires at its
	// bind deadline; a late Consume fails closed.
	third, err := prepareAndBind()
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(11 * time.Second)
	if _, err := launches.Consume(witness.PID, witness.UID); err == nil {
		t.Fatal("expired launch was consumed")
	}

	// Renewal after expiry admits the same still-running Host again.
	fourth, err := prepareAndBind()
	if err != nil {
		t.Fatalf("post-expiry renewal failed: %v", err)
	}
	if fourth.LaunchID == third.LaunchID {
		t.Fatal("post-expiry renewal reused an expired launch")
	}
	if _, err := launches.Consume(witness.PID, witness.UID); err != nil {
		t.Fatal(err)
	}
}

func directLocalAppTestDesktop(t *testing.T, pid, uid uint32) *Connection {
	t.Helper()
	owner, err := newDirectDesktopConnection(DesktopPeerIdentity{OS: OSMacOS, PID: pid, UID: uid, AuditSession: 77}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(owner.Revoke)
	return owner
}
