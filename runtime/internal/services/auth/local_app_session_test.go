package auth

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"google.golang.org/grpc/status"
)

func TestInstalledAppSourcesMayEnterCommonSessionOwner(t *testing.T) {
	for _, trustClass := range []protectedlocal.LocalAppTrustClass{
		protectedlocal.LocalAppTrustBuiltIn,
		protectedlocal.LocalAppTrustVerified,
		protectedlocal.LocalAppTrustUserImported,
	} {
		t.Run(string(trustClass), func(t *testing.T) {
			ownerDone := make(chan struct{})
			connection, err := protectedlocal.EstablishInstalledAppConnection(
				"lar_v1_installed_app",
				trustClass,
				localAppSessionAuthTestIdentifier(0x21),
				localAppSessionAuthTestIdentifier(0x22),
				protectedlocal.ProcessTuple{
					OS:                          protectedlocal.OSWindows,
					PID:                         4321,
					CreationMarker:              "installed-app-start",
					OSLoginSession:              "interactive-login",
					SecurityPrincipal:           "interactive-user",
					CanonicalExecutableIdentity: "installed-app-executable",
					ExecutableDigest:            localAppSessionAuthTestIdentifier(0x23),
					ExecutableTrustSetID:        "installed-app-release",
				},
				ownerDone,
			)
			if err != nil {
				t.Fatal(err)
			}
			if !localAppSessionConnectionAllowed(connection) {
				t.Fatalf("installed %s App connection was rejected before the common session owner", trustClass)
			}
			t.Run("idle scope lifetime", func(t *testing.T) {
				service := &Service{}
				ctx := protectedlocal.ContextWithLocalAppConnection(context.Background(), connection)
				request := &runtimev1.WaitLocalAppSessionEndRequest{}
				if _, err := service.WaitLocalAppSessionEnd(ctx, request); localAppSessionTestReason(err) != runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED {
					t.Fatalf("waiting must not bootstrap an unbound Host: %v", err)
				}
				handle, err := protectedlocal.NewLocalAppSessionHandle(rand.Reader)
				if err != nil {
					t.Fatal(err)
				}
				if err := connection.BindSession(handle); err != nil {
					t.Fatal(err)
				}
				canceled, cancel := context.WithCancel(ctx)
				cancel()
				if _, err := service.WaitLocalAppSessionEnd(canceled, request); !errors.Is(err, context.Canceled) {
					t.Fatalf("canceling a live wait: %v", err)
				}
				wait, stop := context.WithTimeout(ctx, time.Second)
				defer stop()
				ended := make(chan error, 1)
				go func() { _, err := service.WaitLocalAppSessionEnd(wait, request); ended <- err }()
				if !connection.InvalidateSession(handle) {
					t.Fatal("could not retire the bound scope")
				}
				if err := <-ended; err != nil {
					t.Fatalf("idle Host did not observe its retired scope: %v", err)
				}
			})
			connection.Revoke()
			if localAppSessionConnectionAllowed(connection) {
				t.Fatal("revoked installed connection remained eligible")
			}
		})
	}
}

func TestLocalAppSessionRequestsRejectCallerAssertions(t *testing.T) {
	wait := &runtimev1.WaitLocalAppSessionEndRequest{}
	wait.ProtoReflect().SetUnknown([]byte{0x0a, 0x01, 'x'})
	if _, err := (&Service{}).WaitLocalAppSessionEnd(context.Background(), wait); localAppSessionTestReason(err) != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
		t.Fatalf("wait caller assertion error = %v", err)
	}
	open := &runtimev1.OpenLocalAppSessionRequest{}
	open.ProtoReflect().SetUnknown([]byte{0x0a, 0x01, 'x'})
	if _, err := (&Service{}).OpenLocalAppSession(context.Background(), open); localAppSessionTestReason(err) != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
		t.Fatalf("open caller assertion error = %v", err)
	}
	renew := &runtimev1.RenewLocalAppSessionRequest{}
	renew.ProtoReflect().SetUnknown([]byte{0x0a, 0x01, 'x'})
	if _, err := (&Service{}).RenewLocalAppSession(context.Background(), renew); localAppSessionTestReason(err) != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
		t.Fatalf("renew caller assertion error = %v", err)
	}
	rebind := &runtimev1.RebindLocalAppSessionRequest{}
	rebind.ProtoReflect().SetUnknown([]byte{0x0a, 0x01, 'x'})
	if _, err := (&Service{}).RebindLocalAppSession(context.Background(), rebind); localAppSessionTestReason(err) != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
		t.Fatalf("rebind caller assertion error = %v", err)
	}
}

func TestLocalAppSessionResultAndErrorArePostureOnly(t *testing.T) {
	response := localAppSessionResponse(LocalAppSessionProjection{
		Features: &runtimev1.AppFeatureAvailability{AgentManagement: true, LocalAgents: true},
	})
	if response.ProtoReflect().Descriptor().Fields().Len() != 5 ||
		!response.GetFeatures().GetAgentManagement() || !response.GetFeatures().GetLocalAgents() || response.GetFeatures().GetModelSettings() ||
		response.GetState() != runtimev1.LocalAppSessionState_LOCAL_APP_SESSION_STATE_READY ||
		response.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED || response.GetCurrentUser() != nil ||
		response.GetCurrentUserReasonCode() != runtimev1.ReasonCode_CURRENT_USER_DISPLAY_UNAVAILABLE {
		t.Fatalf("session response = %+v", response)
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	assertNoLocalAppPrivateProjectionText(t, string(encoded))

	avatar := "https://cdn.example/avatar.png"
	ready := localAppSessionResponse(LocalAppSessionProjection{
		CurrentUser: &runtimev1.CurrentUserDisplayProjection{
			Handle: "halliday", DisplayName: "Halliday", AvatarUrl: &avatar,
		},
		CurrentUserReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	})
	if ready.GetCurrentUser().GetHandle() != "halliday" || ready.GetCurrentUser().GetDisplayName() != "Halliday" ||
		ready.GetCurrentUser().GetAvatarUrl() != avatar || ready.GetCurrentUserReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
		t.Fatalf("Current User response = %+v", ready)
	}
	readyJSON, err := json.Marshal(ready)
	if err != nil {
		t.Fatal(err)
	}
	assertNoLocalAppPrivateProjectionText(t, string(readyJSON))

	_, projectedErr := (&Service{}).OpenLocalAppSession(context.Background(), &runtimev1.OpenLocalAppSessionRequest{})
	statusJSON, err := json.Marshal(status.Convert(projectedErr).Proto())
	if err != nil {
		t.Fatal(err)
	}
	assertNoLocalAppPrivateProjectionText(t, string(statusJSON))
}

func assertNoLocalAppPrivateProjectionText(t testing.TB, value string) {
	t.Helper()
	lower := strings.ToLower(value)
	for _, forbidden := range []string{
		"subject", "account", "snapshot", "generation", "credential", "session_proof", "peer_proof", "runtime_boot_epoch",
	} {
		if strings.Contains(lower, forbidden) {
			t.Fatalf("private field %q leaked in %s", forbidden, value)
		}
	}
}

func localAppSessionTestReason(err error) runtimev1.ReasonCode {
	reason, _ := grpcerr.ExtractReasonCode(err)
	return reason
}

func localAppSessionAuthTestIdentifier(value byte) protectedlocal.Identifier {
	var identifier protectedlocal.Identifier
	for index := range identifier {
		identifier[index] = value
	}
	return identifier
}
