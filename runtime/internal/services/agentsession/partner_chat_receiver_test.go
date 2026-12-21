package agentsession

import (
	"context"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestPartnerChatReceiverSelectionFollowsAccountAndRegistration(t *testing.T) {
	type ownerKey struct{}
	operator := context.WithValue(t.Context(), ownerKey{}, "acct-1")
	second := context.WithValue(t.Context(), ownerKey{}, "acct-2")
	registrations := []string{"one", "two"}
	options := Options{
		DBPath: filepath.Join(t.TempDir(), "sessions.db"),
		PCWorkOwner: func(ctx context.Context) (string, bool) {
			account, ok := ctx.Value(ownerKey{}).(string)
			return account, ok
		},
		PartnerChatReceivers: func(ctx context.Context, accountID, subject string) ([]PartnerChatCandidate, error) {
			var result []PartnerChatCandidate
			for _, reg := range registrations {
				if subject == "" || subject == reg {
					result = append(result, PartnerChatCandidate{Subject: reg, Projection: &runtimev1.PartnerChatReceiver{
						AppId: "app.chat", DisplayName: "Chat", SourceRef: accountID + "-" + reg,
					}})
				}
			}
			return result, nil
		},
		PCWorkReceivers: func(context.Context, string, string) ([]InstalledPCWorkReceiver, error) {
			return []InstalledPCWorkReceiver{{Subject: "work", Projection: &runtimev1.PcWorkHandoffReceiver{
				AppId: "app.work", LaunchSelector: []byte("pc"),
			}}}, nil
		},
	}
	var svc *Service
	get := func(ctx context.Context) *runtimev1.GetPartnerChatReceiverResponse {
		t.Helper()
		response, err := svc.GetPartnerChatReceiver(ctx, &runtimev1.GetPartnerChatReceiverRequest{})
		if err != nil {
			t.Fatal(err)
		}
		return response
	}
	set := func(ctx context.Context, sourceRef string) error {
		t.Helper()
		response, err := svc.SetPartnerChatReceiver(ctx, &runtimev1.SetPartnerChatReceiverRequest{SourceRef: sourceRef})
		if err == nil && response.GetSelected().GetSourceRef() != sourceRef {
			t.Fatalf("wrong selected source: %v", response)
		}
		return err
	}
	t.Run("select", func(t *testing.T) {
		svc = newStage2Service(t, options)
		if _, err := svc.GetPartnerChatReceiver(t.Context(), &runtimev1.GetPartnerChatReceiverRequest{}); status.Code(err) != codes.PermissionDenied {
			t.Fatalf("non-owner read: %v", err)
		}
		if err := set(t.Context(), "acct-1-one"); status.Code(err) != codes.PermissionDenied {
			t.Fatalf("non-owner write: %v", err)
		}
		if _, err := svc.SetPcWorkHandoffReceiver(operator, &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte("pc")}); err != nil {
			t.Fatal(err)
		}
		if response := get(operator); len(response.Candidates) != 2 || response.Selected != nil {
			t.Fatalf("default selection: %v", response)
		}
		for _, source := range []string{"acct-1-one", "acct-1-two"} {
			if err := set(operator, source); err != nil {
				t.Fatal(err)
			}
		}
		if get(second).Selected != nil || status.Code(set(second, "acct-1-two")) != codes.FailedPrecondition {
			t.Fatal("a different account inherited the selected source")
		}
	})
	svc = newStage2Service(t, options)
	if selected, err := svc.SelectedPartnerChatSubject(t.Context(), "acct-1"); err != nil || selected != "two" {
		t.Fatalf("restored selection: %q %v", selected, err)
	}
	registrations = []string{"one", "replacement"}
	if selected, err := svc.SelectedPartnerChatSubject(t.Context(), "acct-1"); err != nil || selected != "" || get(operator).Selected != nil {
		t.Fatalf("replacement inherited the selection: %q %v", selected, err)
	}
	if !get(operator).SelectionUnavailable {
		t.Fatal("saved selection should be distinguishable from no preference")
	}
	registrations = nil
	if err := set(operator, ""); err != nil || get(operator).SelectionUnavailable {
		t.Fatalf("could not clear unavailable selection without candidates: %v", err)
	}
	registrations = []string{"one"}
	if err := set(operator, "acct-1-one"); err != nil {
		t.Fatal(err)
	}
	if err := set(operator, ""); err != nil || get(operator).Selected != nil {
		t.Fatalf("clear selection: %v", err)
	}
	work, err := svc.GetPcWorkHandoffReceiver(operator, &runtimev1.GetPcWorkHandoffReceiverRequest{})
	if err != nil || work.GetSelected().GetAppId() != "app.work" {
		t.Fatalf("PC work selection changed: %v %v", work, err)
	}
}
