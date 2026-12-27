package runtimeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
)

// scripts/test-presentation-stream-interop.mjs owns this subprocess and its stdin.
func TestPresentationInteropPeer(t *testing.T) {
	dir := os.Getenv("NIMI_TEST_PRESENTATION_DIR")
	if dir == "" {
		t.Skip("run the cross-language presentation streaming gate")
	}
	svc, account, agent := newLocalAppConfigureTestService(t)
	decision, _ := localAppConfigureContext(accountservice.LocalAppOperationCommitPresentation, 0x6d, account)
	_, speechRevision := seedReviewedSpeech(t, svc)
	// As in the direct stream tests, the fixture must supply the owner
	// revalidation dependency for the actual durable write.
	svc.SetLocalAppIngressRevalidator(localAppIngressRevalidatorFunc(func(ctx context.Context, ingress localappop.Ingress) (context.Context, error) {
		current, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
		if !ok || ingress != localappop.IngressAgentPresentationCommit || current.Operation != decision.Operation ||
			current.AccountID != decision.AccountID || current.SessionID != decision.SessionID ||
			current.AppID != decision.AppID || current.RegisteredAppSubject != decision.RegisteredAppSubject {
			return nil, localAppAgentAccessDenied()
		}
		return ctx, nil
	}))
	for _, mib := range []int{12, 40} {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%d.vrm", mib)), largePresentationVRMFixture(mib).Content, 0600); err != nil {
			t.Fatal(err)
		}
	}
	server := grpc.NewServer(grpc.MaxRecvMsgSize((1<<20)+4096),
		grpc.UnaryInterceptor(func(ctx context.Context, req any, info *grpc.UnaryServerInfo, h grpc.UnaryHandler) (any, error) {
			d := decision
			d.Operation = accountservice.LocalAppOperationPresentationSnapshot
			return h(accountservice.ContextWithAuthorizedLocalAppDecision(ctx, d), req)
		}),
		grpc.StreamInterceptor(func(srv any, stream grpc.ServerStream, info *grpc.StreamServerInfo, h grpc.StreamHandler) error {
			d := decision
			if info.FullMethod == runtimev1.RuntimeAgentService_GetAgentPresentationAsset_FullMethodName {
				d.Operation = accountservice.LocalAppOperationPresentationSnapshot
			}
			return h(srv, authorizedFixtureStream{stream, accountservice.ContextWithAuthorizedLocalAppDecision(stream.Context(), d)})
		}))
	runtimev1.RegisterRuntimeAgentServiceServer(server, svc)
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(listener) }()
	t.Cleanup(func() {
		server.Stop()
		if err := <-serveDone; err != nil && err != grpc.ErrServerStopped {
			t.Errorf("serve fixture: %v", err)
		}
	})
	if err := json.NewEncoder(os.Stdout).Encode(map[string]string{"address": listener.Addr().String(), "handle": mintLocalAppAgentHandle(decision, agent), "speechRevision": speechRevision}); err != nil {
		t.Fatal(err)
	}
	_, err = io.Copy(io.Discard, os.Stdin)
	if err != nil {
		t.Fatal(err)
	}
}
