package grpcserver

import (
	"context"
	"encoding/json"
	"maps"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	"google.golang.org/protobuf/proto"
)

func TestHomeHarnessPCWorkReceiverSelection(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	path, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	user, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, path, user, localappkernel.Options{HostInstallID: "home-receiver", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	svc, err := openProductionAgentSessionService(config.Config{LocalStatePath: filepath.Join(t.TempDir(), "state.json")}, nil, nil, nil, nil, kernel,
		func(context.Context) (string, bool) { return "owner", true }, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = svc.Close() })
	domains := []string{"agent.local", "agent.session.manage", "agent.body.pc"}
	other := commitHandoffReceiver(t, ctx, kernel, localappkernel.RegisterInstalledInput{
		AppID: "nimi.harness", DisplayName: "Nimi Harness", SourceClass: localappkernel.SourceClassUserImported, SourceRef: "package:other",
		ProjectRoot: root, ManifestPath: filepath.Join(root, "nimi.app.yaml"), RawDeclaration: domains,
		ImmutableLineageID: "lineage:other", ProvenanceRevision: 1, ExecutionProfileRef: "exec:other", HostExecutableDigest: "host:other", PayloadRootDigest: "payload:other",
	})
	choices := func() *runtimev1.GetPcWorkHandoffReceiverResponse {
		t.Helper()
		got, err := svc.GetPcWorkHandoffReceiver(ctx, &runtimev1.GetPcWorkHandoffReceiverRequest{})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := choices(); len(got.Candidates) != 1 || got.Selected != nil {
		t.Fatalf("matching App ID became a default: %v", got)
	}
	home, err := kernel.Registrations().RegisterPlatformSourceDevelopment(ctx, localappkernel.RegisterPlatformSourceInput{
		BindingSlot: appservice.HomeHarnessBindingSlot, AppID: "nimi.harness", DisplayName: "Nimi Harness", RawDeclaration: domains,
		ProjectRoot: root, ManifestPath: filepath.Join(root, "nimi.app.yaml"), HostExecutableDigest: "host:home",
	})
	if err != nil {
		t.Fatal(err)
	}
	want := &runtimev1.PcWorkHandoffReceiver{AppId: home.AppID, DisplayName: home.DisplayName, LaunchSelector: []byte(home.RegistrationHandle),
		ActivitySourceRef: appactivity.AppSourceRef("owner", home.RegisteredAppSubject), IncludedWithHome: true}
	if got := choices(); len(got.Candidates) != 2 || !proto.Equal(got.Candidates[0], want) || !proto.Equal(got.Selected, want) {
		t.Fatalf("Home registration not preferred: %v", got)
	}
	sender := smokeLocalAppAppService{appID: "example.sender", accountID: "owner", subject: "publisher", allowedDomains: map[localappop.Domain]bool{"agent.local": true}}
	previewCtx, err := sender.AuthorizeLocalAppIngress(ctx, localappop.IngressAgentSessionHandoffReceiverGet)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := svc.GetSelectedPcWorkHandoffReceiver(previewCtx, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{})
	if err != nil || preview.GetSelected().GetActivitySourceRef() != want.ActivitySourceRef || len(preview.GetSelected().GetLaunchSelector()) != 0 {
		t.Fatalf("Home preview: %v %v", preview, err)
	}
	routeCtx, err := sender.AuthorizeLocalAppIngress(ctx, localappop.IngressAgentSessionRouteSubmit)
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{AgentHandle: "agent", RequestId: "handoff", EntrySurface: "pc_work_handoff",
		HandoffBriefText: "Review the draft", ConfirmedHandoffReceiverRef: proto.String(want.ActivitySourceRef)})
	if err != nil || receipt.GetHandoffReceiver().GetActivitySourceRef() != want.ActivitySourceRef || receipt.GetOutboxId() == "" {
		t.Fatalf("Home submission: %v %v", receipt, err)
	}
	if _, err := svc.SetPcWorkHandoffReceiver(ctx, &runtimev1.SetPcWorkHandoffReceiverRequest{LaunchSelector: []byte(other.RegistrationHandle)}); err != nil {
		t.Fatal(err)
	}
	if got := choices(); string(got.GetSelected().GetLaunchSelector()) != other.RegistrationHandle {
		t.Fatalf("lost explicit preference: %v", got)
	}
	if err := kernel.Registrations().Tombstone(ctx, other.RegistrationHandle); err != nil {
		t.Fatal(err)
	}
	if got := choices(); got.Selected != nil || len(got.Candidates) != 1 {
		t.Fatalf("unavailable preference was silently replaced: %v", got)
	}
	preview, err = svc.GetSelectedPcWorkHandoffReceiver(previewCtx, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{})
	if err != nil || preview.GetSelected() != nil {
		t.Fatalf("unavailable selection: %v %v", preview, err)
	}
	cleared, err := svc.SetPcWorkHandoffReceiver(ctx, &runtimev1.SetPcWorkHandoffReceiverRequest{})
	if err != nil || !proto.Equal(cleared.GetSelected(), want) || !proto.Equal(choices().Selected, want) {
		t.Fatalf("clear did not restore Home: %v %v", cleared, err)
	}
	if err := kernel.Registrations().Tombstone(ctx, home.RegistrationHandle); err != nil {
		t.Fatal(err)
	}
	if got := choices(); got.Selected != nil || len(got.Candidates) != 0 {
		t.Fatalf("stale Home binding: %v", got)
	}
}

func TestPersonalInboxProductionBindingMatchesCurrentPublisher(t *testing.T) {
	svc, err := openProductionAgentSessionService(config.Config{LocalStatePath: filepath.Join(t.TempDir(), "state.json")}, nil, nil, nil, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = svc.Close() })
	desktop := smokeLocalAppAppService{appID: "nimi.desktop", accountID: "owner", subject: "desktop",
		allowedDomains: map[localappop.Domain]bool{"agent.local": true, "agent.personal": true, "agent.session.manage": true}}
	web := smokeLocalAppAppService{appID: "nimi.web", accountID: "owner", subject: "web", trustClass: accountservice.LocalAppTrustClassRemote,
		allowedDomains: map[localappop.Domain]bool{"agent.local": true, "agent.personal": true}}
	ctx := func(app smokeLocalAppAppService, ingress localappop.Ingress) context.Context {
		t.Helper()
		c, err := app.AuthorizeLocalAppIngress(t.Context(), ingress)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	const agent = "local-native-id"
	native, err := svc.RouteAndSubmitInput(ctx(desktop, localappop.IngressAgentSessionRouteSubmit), &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle: agent, RequestId: "desktop", ExplicitWorkSessionRef: "__general_inbox__", Text: "Where to go?", AttachmentPaths: []string{"/local/private"},
	})
	if err != nil || native.GetWorkSessionRecord().GetAgentBinding() != agent {
		t.Fatalf("native receipt: %v %v", native, err)
	}
	var previous string
	for _, app := range []smokeLocalAppAppService{desktop, web} {
		view := ctx(app, localappop.IngressAgentSessionGet)
		decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(view)
		got, err := svc.GetSession(view, &runtimev1.GetSessionRequest{
			WorkSessionRef: native.ResolvedWorkSessionRef, IncludeRecentEvents: true, PersonalOnly: proto.Bool(true),
		})
		binding := got.GetWorkSessionRecord().GetAgentBinding()
		if err != nil || binding == agent || binding == previous || binding != runtimeagent.MintLocalAppAgentBinding(decision, agent) {
			t.Fatalf("current publisher binding: %v %v", got, err)
		}
		previous = binding
		var fields map[string]string
		if len(got.RecentEvents) != 1 || json.Unmarshal([]byte(got.RecentEvents[0].PayloadJson), &fields) != nil ||
			!maps.Equal(fields, map[string]string{"requestId": "desktop", "text": "Where to go?", "turnRef": got.RecentEvents[0].EventId}) {
			t.Fatalf("personal inbox payload: %v", got.RecentEvents)
		}
	}
}
