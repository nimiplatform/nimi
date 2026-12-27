package grpcserver

import (
	"context"
	"encoding/json"
	"maps"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	"google.golang.org/protobuf/proto"
)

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
