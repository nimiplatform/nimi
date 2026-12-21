package grpcserver

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/health"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/agentsession"
	auditservice "github.com/nimiplatform/nimi/runtime/internal/services/audit"
	authservice "github.com/nimiplatform/nimi/runtime/internal/services/auth"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
)

type recordingFormalAppAdmission struct {
	calls        []string
	bindingSlots []string
	connection   *protectedlocal.LocalAppConnection
}

type protectedDesktopVideoAITestService struct {
	runtimev1.UnimplementedRuntimeAiServiceServer
	runtimev1.UnimplementedRuntimeAiVideoSessionServiceServer
	runtimev1.UnimplementedRuntimeAiVisualSessionServiceServer
}

func (admission *recordingFormalAppAdmission) AuthorizeFormalAppIngress(ctx context.Context, appID string, bindingSlot string, boot protectedlocal.Identifier, ingress localappop.Ingress) (context.Context, error) {
	classification, err := localappop.ClassifyIngress(ingress)
	if err != nil {
		return nil, err
	}
	admission.calls = append(admission.calls, appID+":"+string(classification.Domain))
	admission.bindingSlots = append(admission.bindingSlots, bindingSlot)
	decision := accountservice.LocalAppCallerDecision{
		SessionID: boot, RuntimeBootEpoch: boot, AppID: appID,
		AccountID: "account-1", RealmEnvironmentID: "realm-1", AccountGeneration: 1,
		Operation: classification.Operation, AuthorityClass: classification.Class,
		OperationCapability: string(classification.Domain), RegisteredAppSubject: "ras_v1_formal_test_subject",
	}
	if admission.connection != nil {
		handle, _ := admission.connection.Session()
		decision.SessionID = handle.SessionID
		decision.SessionInvalidated, _ = admission.connection.SessionInvalidated(handle)
		ctx = protectedlocal.ContextWithLocalAppConnection(ctx, admission.connection)
	}
	return accountservice.ContextWithAuthorizedLocalAppDecision(ctx, decision), nil
}

func (admission *recordingFormalAppAdmission) BindFormalAppSession(ctx context.Context, appID string, bindingSlot string, _ protectedlocal.Identifier) (context.Context, func(), error) {
	admission.calls = append(admission.calls, appID+":session")
	admission.bindingSlots = append(admission.bindingSlots, bindingSlot)
	return ctx, func() {}, nil
}

func TestDesktopFormalSessionUsesRequestEmptyMechanicBinding(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	admission := &recordingFormalAppAdmission{}
	reached := false
	_, err := newUnaryProtectedDesktopTransportInterceptor(manager, nil, nil, admission)(
		protectedAccountProfileTestContext(connection),
		&runtimev1.OpenLocalAppSessionRequest{},
		&grpc.UnaryServerInfo{FullMethod: protectedOpenLocalAppSessionMethod},
		func(context.Context, any) (any, error) {
			reached = true
			return &runtimev1.OpenLocalAppSessionResponse{}, nil
		},
	)
	if err != nil || !reached {
		t.Fatalf("formal session reached=%v err=%v", reached, err)
	}
	if len(admission.calls) != 1 || admission.calls[0] != envelope.ProtectedDesktopAppID+":session" {
		t.Fatalf("formal session calls = %v", admission.calls)
	}
	if len(admission.bindingSlots) != 1 || admission.bindingSlots[0] != protectedlocal.DesktopAccountProductProfileID {
		t.Fatalf("formal session binding slots = %v", admission.bindingSlots)
	}
}

func TestDesktopUnaryInterceptorInjectsCanonicalConversationDecision(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	provider := &protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})}
	admission := &recordingFormalAppAdmission{}
	ctx := protectedAccountProfileTestContext(connection)
	reached := false
	_, err := newUnaryProtectedDesktopTransportInterceptor(manager, provider, nil, admission)(ctx, &runtimev1.OpenLocalAppConversationRequest{}, &grpc.UnaryServerInfo{
		FullMethod: "/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppConversation",
	}, func(callContext context.Context, _ any) (any, error) {
		reached = true
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext)
		if !ok || decision.AppID != envelope.ProtectedDesktopAppID || decision.Operation != accountservice.LocalAppOperationOpenConversation ||
			decision.RegisteredAppSubject != "ras_v1_formal_test_subject" || strings.HasPrefix(decision.RegisteredAppSubject, "protected-product:") {
			t.Fatalf("Desktop unary decision = %+v ok=%v", decision, ok)
		}
		return &runtimev1.OpenLocalAppConversationResponse{}, nil
	})
	if err != nil || !reached {
		t.Fatalf("Desktop unary reached=%v err=%v", reached, err)
	}
	if len(admission.calls) != 1 {
		t.Fatalf("built-in App admission calls = %v", admission.calls)
	}
}

func TestDesktopStreamInterceptorInjectsCanonicalConversationDecision(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	provider := &protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})}
	admission := &recordingFormalAppAdmission{}
	reached := false
	err := newStreamProtectedDesktopTransportInterceptor(manager, provider, admission)(nil, &recordingServerStream{ctx: protectedAccountProfileTestContext(connection)}, &grpc.StreamServerInfo{
		FullMethod:     "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppConversationEvents",
		IsServerStream: true,
	}, func(_ any, protectedStream grpc.ServerStream) error {
		reached = true
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(protectedStream.Context())
		if !ok || decision.AppID != envelope.ProtectedDesktopAppID || decision.Operation != accountservice.LocalAppOperationSubscribeConversation ||
			decision.RegisteredAppSubject != "ras_v1_formal_test_subject" || strings.HasPrefix(decision.RegisteredAppSubject, "protected-product:") {
			t.Fatalf("Desktop stream decision = %+v ok=%v", decision, ok)
		}
		return nil
	})
	if err != nil || !reached {
		t.Fatalf("Desktop stream reached=%v err=%v", reached, err)
	}
}

func TestFormalAppUnaryAdmissionPrecedesAccountProductPrincipal(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	for _, testCase := range []struct {
		name  string
		appID string
		ctx   context.Context
	}{
		{name: "Desktop self", appID: envelope.ProtectedDesktopAppID, ctx: protectedAccountProfileTestContext(connection)},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			admission := &recordingFormalAppAdmission{}
			reached := false
			_, err := newUnaryProtectedDesktopTransportInterceptor(
				manager, unavailableProtectedAccountPrincipalTestProvider{}, nil, admission,
			)(testCase.ctx, &runtimev1.GetLocalAppAgentManagerSnapshotRequest{AgentHandle: "agent_ref_test"}, &grpc.UnaryServerInfo{
				FullMethod: "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentManagerSnapshot",
			}, func(callContext context.Context, _ any) (any, error) {
				reached = true
				decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext)
				if !ok || decision.AppID != testCase.appID || decision.Operation != accountservice.LocalAppOperationManagerSnapshot {
					t.Fatalf("formal App decision = %+v ok=%v", decision, ok)
				}
				if isDesktopAccountHost(callContext) != (testCase.appID == envelope.ProtectedDesktopAppID) {
					t.Fatal("incorrect account role for the verified Desktop profile")
				}
				if _, ok := protectedprincipal.FromContext(callContext); ok {
					t.Fatal("formal App operation retained a separate account-product principal")
				}
				return &runtimev1.GetLocalAppAgentManagerSnapshotResponse{}, nil
			})
			if err != nil || !reached || len(admission.calls) != 1 {
				t.Fatalf("formal App admission reached=%v calls=%v err=%v", reached, admission.calls, err)
			}
		})
	}
}

func TestFormalVideoSessionBindsExistingTechnicalSessionCleanup(t *testing.T) {
	manager, desktop := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), desktop)); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct {
		name string
		ctx  context.Context
	}{
		{"Desktop", protectedAccountProfileTestContext(desktop)},
	} {
		t.Run(entry.name, func(t *testing.T) {
			connection := newGRPCLocalAppConnection(t, 0x78)
			handle := protectedlocal.LocalAppSessionHandle{SessionID: grpcLocalAppIdentifier(0x79), SessionProof: grpcLocalAppIdentifier(0x7a)}
			if err := connection.BindSession(handle); err != nil {
				t.Fatal(err)
			}
			admission := &recordingFormalAppAdmission{connection: connection}
			owner := &localAppRealtimeRevokerStub{}
			_, err := newUnaryProtectedDesktopTransportInterceptor(manager, nil, nil, admission)(entry.ctx, &runtimev1.OpenVideoSessionRequest{}, &grpc.UnaryServerInfo{
				Server: owner, FullMethod: protectedOpenVideoSessionMethod,
			}, func(context.Context, any) (any, error) {
				return &runtimev1.OpenVideoSessionResponse{VideoSessionId: "video-1", Generation: 1}, nil
			})
			if err != nil || !connection.SessionOwnsResource(handle, protectedLocalAppVideoResourcePrefix+"video-1") {
				t.Fatalf("formal video resource was not bound: %v", err)
			}
			_, err = newUnaryProtectedDesktopTransportInterceptor(manager, nil, nil, admission)(entry.ctx, &runtimev1.OpenVisualSessionRequest{}, &grpc.UnaryServerInfo{
				Server: owner, FullMethod: protectedVisualSessionOpenMethod,
			}, func(context.Context, any) (any, error) {
				return &runtimev1.OpenVisualSessionResponse{VisualSessionId: "visual-1", Generation: 1}, nil
			})
			if err != nil || !connection.SessionOwnsResource(handle, protectedLocalAppVisualResourcePrefix+"visual-1") {
				t.Fatalf("formal visual resource was not bound: %v", err)
			}
			connection.Revoke()
			if owner.revokedVisualID != "visual-1" {
				t.Fatalf("revoked visual session = %q", owner.revokedVisualID)
			}
			if owner.videoCalls != 1 {
				t.Fatalf("connection loss cleanup count = %d", owner.videoCalls)
			}
		})
	}
}

func TestFormalAppStreamAdmissionPrecedesAccountProductPrincipal(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	for _, testCase := range []struct {
		name  string
		appID string
		ctx   context.Context
	}{
		{name: "Desktop self", appID: envelope.ProtectedDesktopAppID, ctx: protectedAccountProfileTestContext(connection)},
	} {
		for _, rpc := range []struct {
			method       string
			clientStream bool
			operation    accountservice.LocalAppOperation
		}{
			{"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppEmbodimentEvents", false, accountservice.LocalAppOperationEmbodimentEventsSubscribe},
			{protectedPresentationAssetMethod, false, accountservice.LocalAppOperationPresentationSnapshot},
			{protectedCommitPresentationMethod, true, accountservice.LocalAppOperationCommitPresentation},
		} {
			t.Run(testCase.name+rpc.method, func(t *testing.T) {
				admission := &recordingFormalAppAdmission{}
				reached := false
				err := newStreamProtectedDesktopTransportInterceptor(
					manager, unavailableProtectedAccountPrincipalTestProvider{}, admission,
				)(nil, &recordingServerStream{ctx: testCase.ctx}, &grpc.StreamServerInfo{
					FullMethod: rpc.method, IsClientStream: rpc.clientStream, IsServerStream: !rpc.clientStream,
				}, func(_ any, protectedStream grpc.ServerStream) error {
					reached = true
					decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(protectedStream.Context())
					if !ok || decision.AppID != testCase.appID || decision.Operation != rpc.operation {
						t.Fatalf("formal App stream decision = %+v ok=%v", decision, ok)
					}
					if isDesktopAccountHost(protectedStream.Context()) != (testCase.appID == envelope.ProtectedDesktopAppID) {
						t.Fatal("incorrect account role for the verified stream profile")
					}
					if _, ok := protectedprincipal.FromContext(protectedStream.Context()); ok {
						t.Fatal("formal App stream retained a separate account-product principal")
					}
					return nil
				})
				if err != nil || !reached || len(admission.calls) != 1 {
					t.Fatalf("formal App stream admission reached=%v calls=%v err=%v", reached, admission.calls, err)
				}
			})
		}
	}
}

func TestDesktopClientStreamInjectsCanonicalBaseOperationDecision(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	provider := &protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})}
	admission := &recordingFormalAppAdmission{}
	reached := false
	err := newStreamProtectedDesktopTransportInterceptor(manager, provider, admission)(nil, &recordingServerStream{ctx: protectedAccountProfileTestContext(connection)}, &grpc.StreamServerInfo{
		FullMethod:     protectedWriteLocalAppAssetMethod,
		IsClientStream: true,
	}, func(_ any, protectedStream grpc.ServerStream) error {
		reached = true
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(protectedStream.Context())
		if !ok || decision.AppID != envelope.ProtectedDesktopAppID ||
			decision.Operation != accountservice.LocalAppOperationStorageAssetWrite ||
			decision.AuthorityClass != localappop.AuthorityClassBase {
			t.Fatalf("Desktop base operation decision = %+v ok=%v", decision, ok)
		}
		return nil
	})
	if err != nil || !reached {
		t.Fatalf("Desktop client stream reached=%v err=%v", reached, err)
	}
	if len(admission.calls) != 1 || admission.calls[0] != envelope.ProtectedDesktopAppID+":" {
		t.Fatalf("Desktop base admission calls = %v", admission.calls)
	}
}

func TestProtectedDesktopRPCTransportRejectsOrdinaryConnection(t *testing.T) {
	serverSide, clientSide := net.Pipe()
	defer func() { _ = serverSide.Close() }()
	defer func() { _ = clientSide.Close() }()
	if _, _, err := newProtectedDesktopTransportCredentials(nil).ServerHandshake(serverSide); err == nil {
		t.Fatal("ordinary net.Conn passed protected Desktop transport handshake")
	}
}

func TestNativeVerifiedDesktopListenerRejectsOrdinaryConnection(t *testing.T) {
	serverSide, clientSide := net.Pipe()
	defer func() { _ = clientSide.Close() }()
	listener := &nativeVerifiedDesktopListener{Listener: &protectedDesktopOneShotListener{connection: serverSide}}
	accepted, err := listener.Accept()
	if accepted != nil {
		_ = accepted.Close()
		t.Fatal("ordinary net.Conn was promoted to a verified native Desktop connection")
	}
	if err == nil {
		t.Fatal("ordinary net.Conn passed native verified Desktop listener")
	}
}

func TestProtectedDesktopProductControlAdmitsExactDependencyJobControls(t *testing.T) {
	for _, method := range []string{
		"/nimi.runtime.v1.RuntimeLocalService/ApplyLocalEnvironmentPlan",
		"/nimi.runtime.v1.RuntimeLocalService/StartLocalEnvironmentDependencyJob",
		"/nimi.runtime.v1.RuntimeLocalService/CancelLocalEnvironmentDependencyJob",
		"/nimi.runtime.v1.RuntimeLocalService/RetryLocalEnvironmentDependencyJob",
		"/nimi.runtime.v1.RuntimeLocalService/RepairLocalEnvironmentDependency",
	} {
		role, allowed := protectedDesktopMethodRole(method)
		if !allowed || role != protectedlocal.RoleVerifiedDesktopProcess {
			t.Fatalf("dependency job method %q role = %q allowed=%v", method, role, allowed)
		}
	}
}

func TestProtectedDesktopRPCTransportBindsVerifiedConnectionAndGatesAdmittedServices(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	authService := authservice.NewWithDependencies(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		auditlog.New(64),
		60,
		86400,
		authservice.WithDesktopSessionManager(manager),
	)
	accountService := &protectedDesktopAccountTestService{}
	healthState := health.NewState()
	healthState.SetStatus(health.StatusReady, "ready")
	healthState.SetActivity(3, 2)
	auditService := &protectedDesktopAuditTestService{healthService: auditservice.New(healthState, slog.Default())}
	localService := &protectedDesktopLocalTestService{}
	appService := &protectedDesktopAppTestService{}
	runtimeControlService := &protectedDesktopRuntimeControlTestService{}
	rpcRegistry := newActiveRPCRegistry(nil)
	formalAdmission := &recordingFormalAppAdmission{}
	server := newProtectedDesktopRPCServer(
		runtimeControlService,
		authService,
		accountService,
		&runtimev1.UnimplementedRuntimeRealmRealtimeServiceServer{},
		auditService,
		localService,
		&protectedDesktopVideoAITestService{},
		&runtimev1.UnimplementedRuntimeAgentServiceServer{},
		&runtimev1.UnimplementedRuntimeConnectorServiceServer{},
		appService,
		&runtimev1.UnimplementedRuntimeDevelopmentServiceServer{},
		&runtimev1.UnimplementedRuntimeArtifactServiceServer{},
		manager,
		accountService,
		nil,
		formalAdmission,
		rpcRegistry,
		nil,
	)
	sessions, err := agentsession.Open(agentsession.Options{
		DBPath: filepath.Join(t.TempDir(), "sessions.db"),
		PCWorkOwner: func(ctx context.Context) (string, bool) {
			principal, ok := protectedprincipal.FromContext(ctx)
			return principal.AccountID, ok && isDesktopAccountHost(ctx)
		},
		PartnerChatReceivers: func(_ context.Context, accountID, _ string) ([]agentsession.PartnerChatCandidate, error) {
			if accountID != "account-protected" {
				return nil, status.Error(codes.PermissionDenied, "unexpected account")
			}
			return []agentsession.PartnerChatCandidate{{Subject: "registered-chat", Projection: &runtimev1.PartnerChatReceiver{
				AppId: "example.chat", DisplayName: "Chat", SourceRef: "src_chat",
			}}}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sessions.Close() })
	runtimev1.RegisterAgentSessionServiceServer(server, sessions)
	for _, serviceName := range []string{
		"nimi.runtime.v1.RuntimeAuditService",
		"nimi.runtime.v1.RuntimeLocalService",
		"nimi.runtime.v1.RuntimeAiService",
		"nimi.runtime.v1.RuntimeAiVideoSessionService",
		"nimi.runtime.v1.RuntimeAiVisualSessionService",
		"nimi.runtime.v1.RuntimeAgentService",
		"nimi.runtime.v1.RuntimeConnectorService",
	} {
		if _, registered := server.GetServiceInfo()[serviceName]; !registered {
			t.Fatalf("protected Desktop server did not register %s", serviceName)
		}
	}
	baseListener := bufconn.Listen(1024 * 1024)
	listener := &protectedDesktopTestListener{Listener: baseListener, connection: connection}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(listener) }()
	t.Cleanup(func() {
		server.Stop()
		_ = baseListener.Close()
		if err := <-serveDone; err != nil {
			t.Errorf("server shutdown: %v", err)
		}
	})

	clientConn, err := grpc.DialContext(
		context.Background(),
		"passthrough:///protected-desktop-test",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return baseListener.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
	)
	if err != nil {
		t.Fatalf("dial protected Desktop transport: %v", err)
	}
	t.Cleanup(func() { _ = clientConn.Close() })
	client := runtimev1.NewRuntimeAuthServiceClient(clientConn)
	accountClient := runtimev1.NewRuntimeAccountServiceClient(clientConn)
	auditClient := runtimev1.NewRuntimeAuditServiceClient(clientConn)
	localClient := runtimev1.NewRuntimeLocalServiceClient(clientConn)
	machineContext := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopMachineProductNativeMarker,
		"x-nimi-app-id", envelope.ProtectedDesktopAppID,
	))

	_, err = accountClient.GetAccountSessionStatus(context.Background(), &runtimev1.GetAccountSessionStatusRequest{})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH {
		t.Fatalf("account request without Desktop session reason = %v (present=%v), err=%v", reason, ok, err)
	}
	_, err = localClient.GetProductControlRecord(machineContext, &runtimev1.GetProductControlRecordRequest{})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH {
		t.Fatalf("product-control request without Desktop session reason = %v (present=%v), err=%v", reason, ok, err)
	}
	_, err = auditClient.ListDesktopAuditEvents(machineContext, &runtimev1.ListDesktopAuditEventsRequest{})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH || auditService.projectionCalled {
		t.Fatalf("audit projection without Desktop session reason = %v (present=%v), called=%v err=%v", reason, ok, auditService.projectionCalled, err)
	}
	_, err = auditClient.GetRuntimeHealth(machineContext, &runtimev1.GetRuntimeHealthRequest{})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH {
		t.Fatalf("health request without Desktop session reason = %v (present=%v), err=%v", reason, ok, err)
	}
	dependencyJobCallsWithoutSession := []struct {
		name string
		call func() error
	}{
		{name: "ApplyLocalEnvironmentPlan", call: func() error {
			_, callErr := localClient.ApplyLocalEnvironmentPlan(machineContext, &runtimev1.ApplyLocalEnvironmentPlanRequest{})
			return callErr
		}},
		{name: "StartLocalEnvironmentDependencyJob", call: func() error {
			_, callErr := localClient.StartLocalEnvironmentDependencyJob(machineContext, &runtimev1.StartLocalEnvironmentDependencyJobRequest{})
			return callErr
		}},
		{name: "CancelLocalEnvironmentDependencyJob", call: func() error {
			_, callErr := localClient.CancelLocalEnvironmentDependencyJob(machineContext, &runtimev1.CancelLocalEnvironmentDependencyJobRequest{})
			return callErr
		}},
		{name: "RetryLocalEnvironmentDependencyJob", call: func() error {
			_, callErr := localClient.RetryLocalEnvironmentDependencyJob(machineContext, &runtimev1.RetryLocalEnvironmentDependencyJobRequest{})
			return callErr
		}},
		{name: "RepairLocalEnvironmentDependency", call: func() error {
			_, callErr := localClient.RepairLocalEnvironmentDependency(machineContext, &runtimev1.RepairLocalEnvironmentDependencyRequest{})
			return callErr
		}},
	}
	for _, call := range dependencyJobCallsWithoutSession {
		if callErr := call.call(); callErr == nil {
			t.Fatalf("%s without Desktop session unexpectedly succeeded", call.name)
		} else if reason, ok := grpcerr.ExtractReasonCode(callErr); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH {
			t.Fatalf("%s without Desktop session reason = %v (present=%v), err=%v", call.name, reason, ok, callErr)
		}
	}
	if localService.environmentPlanApplyBound || localService.dependencyJobBound || localService.cancelDependencyJobBound || localService.retryDependencyJobBound || localService.repairDependencyJobBound {
		t.Fatalf("dependency plan/job handler ran before Desktop session: apply=%v start=%v cancel=%v retry=%v repair=%v", localService.environmentPlanApplyBound, localService.dependencyJobBound, localService.cancelDependencyJobBound, localService.retryDependencyJobBound, localService.repairDependencyJobBound)
	}

	response, err := client.OpenDesktopSession(context.Background(), &runtimev1.OpenDesktopSessionRequest{})
	if err != nil {
		t.Fatalf("OpenDesktopSession over protected transport: %v", err)
	}
	if len(response.GetDesktopSessionId()) != protectedlocal.IdentifierBytes || len(response.GetRuntimeBootEpoch()) != protectedlocal.IdentifierBytes {
		t.Fatalf("protected response lengths: session=%d epoch=%d", len(response.GetDesktopSessionId()), len(response.GetRuntimeBootEpoch()))
	}
	t.Run("partner chat management requires the verified Desktop account profile", func(t *testing.T) {
		sessionClient := runtimev1.NewAgentSessionServiceClient(clientConn)
		owner := metadata.NewOutgoingContext(t.Context(), metadata.Pairs(
			protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker,
			"x-nimi-app-id", envelope.ProtectedDesktopAppID,
		))
		get := &runtimev1.GetPartnerChatReceiverRequest{}
		set := &runtimev1.SetPartnerChatReceiverRequest{SourceRef: "src_chat"}
		for _, method := range []string{runtimev1.AgentSessionService_GetPartnerChatReceiver_FullMethodName, runtimev1.AgentSessionService_SetPartnerChatReceiver_FullMethodName} {
			if protectedLocalAppUnaryMethodAllowed(method) {
				t.Fatalf("ordinary App can manage chat using %s", method)
			}
		}
		for _, denied := range []context.Context{t.Context(), machineContext, metadata.NewOutgoingContext(t.Context(), metadata.Pairs(
			protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker,
			"x-nimi-app-id", "example.chat",
		))} {
			if _, err := sessionClient.GetPartnerChatReceiver(denied, get); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("unauthorized Get: %v", err)
			}
			if _, err := sessionClient.SetPartnerChatReceiver(denied, set); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("unauthorized Set: %v", err)
			}
		}
		if current, err := sessionClient.GetPartnerChatReceiver(owner, get); err != nil || len(current.Candidates) != 1 || current.Selected != nil {
			t.Fatalf("initial selection: %v %v", current, err)
		}
		if result, err := sessionClient.SetPartnerChatReceiver(owner, set); err != nil || result.GetSelected().GetSourceRef() != "src_chat" {
			t.Fatalf("select: %v %v", result, err)
		}
		if current, err := sessionClient.GetPartnerChatReceiver(owner, get); err != nil || current.GetSelected().GetAppId() != "example.chat" {
			t.Fatalf("read selection: %v %v", current, err)
		}
	})
	healthResponse, err := auditClient.GetRuntimeHealth(machineContext, &runtimev1.GetRuntimeHealthRequest{})
	if err != nil || healthResponse.GetStatus() != runtimev1.RuntimeHealthStatus_RUNTIME_HEALTH_STATUS_READY || healthResponse.GetQueueDepth() != 3 {
		t.Fatalf("GetRuntimeHealth protected carrier = (%+v, %v)", healthResponse, err)
	}

	_, err = client.OpenLocalAppSession(context.Background(), &runtimev1.OpenLocalAppSessionRequest{})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH {
		t.Fatalf("non-allowlisted protected RPC reason = %v (present=%v), err=%v", reason, ok, err)
	}
	statusResponse, err := accountClient.GetAccountSessionStatus(context.Background(), &runtimev1.GetAccountSessionStatusRequest{})
	if err != nil || statusResponse.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED || !accountService.statusBound {
		t.Fatalf("GetAccountSessionStatus protected carrier = (%+v, %v), bound=%v", statusResponse, err, accountService.statusBound)
	}
	productControlResponse, err := localClient.GetProductControlRecord(machineContext, &runtimev1.GetProductControlRecordRequest{})
	if err != nil || productControlResponse.GetJson() == "" || !localService.productControlBound {
		t.Fatalf("GetProductControlRecord protected carrier = (%+v, %v), bound=%v", productControlResponse, err, localService.productControlBound)
	}
	environmentPlanApplyResponse, err := localClient.ApplyLocalEnvironmentPlan(machineContext, &runtimev1.ApplyLocalEnvironmentPlanRequest{
		Resolution:     &runtimev1.ResolveLocalEnvironmentPlanRequest{CapabilityContract: "audio.synthesize"},
		ExpectedPlanId: "localenv_plan_protected",
		Confirmed:      true,
	})
	if err != nil || environmentPlanApplyResponse.GetPlan().GetPlanId() == "" || !localService.environmentPlanApplyBound {
		t.Fatalf("ApplyLocalEnvironmentPlan protected carrier = (%+v, %v), bound=%v", environmentPlanApplyResponse, err, localService.environmentPlanApplyBound)
	}
	dependencyJobResponse, err := localClient.StartLocalEnvironmentDependencyJob(machineContext, &runtimev1.StartLocalEnvironmentDependencyJobRequest{
		EnvironmentKey:   "native-engine-package.llama|llama.cpp.package|host|windows/amd64|root|llama.cpp.cpu",
		DependencyFamily: "native-engine-package.llama",
		DependencyId:     "llama.cpp.package",
		SourceKind:       "managed",
		Confirmed:        true,
		ConsumerScope:    "llama.cpp.cpu",
	})
	if err != nil || dependencyJobResponse.GetJob().GetJobId() == "" || !localService.dependencyJobBound {
		t.Fatalf("StartLocalEnvironmentDependencyJob protected carrier = (%+v, %v), bound=%v", dependencyJobResponse, err, localService.dependencyJobBound)
	}
	cancelResponse, err := localClient.CancelLocalEnvironmentDependencyJob(machineContext, &runtimev1.CancelLocalEnvironmentDependencyJobRequest{JobId: "dependency-job-protected"})
	if err != nil || cancelResponse.GetJob().GetJobId() == "" || !localService.cancelDependencyJobBound {
		t.Fatalf("CancelLocalEnvironmentDependencyJob protected carrier = (%+v, %v), bound=%v", cancelResponse, err, localService.cancelDependencyJobBound)
	}
	retryResponse, err := localClient.RetryLocalEnvironmentDependencyJob(machineContext, &runtimev1.RetryLocalEnvironmentDependencyJobRequest{JobId: "dependency-job-protected", Confirmed: true})
	if err != nil || retryResponse.GetJob().GetJobId() == "" || !localService.retryDependencyJobBound {
		t.Fatalf("RetryLocalEnvironmentDependencyJob protected carrier = (%+v, %v), bound=%v", retryResponse, err, localService.retryDependencyJobBound)
	}
	repairResponse, err := localClient.RepairLocalEnvironmentDependency(machineContext, &runtimev1.RepairLocalEnvironmentDependencyRequest{
		EnvironmentKey:   "native-engine-package.llama|llama.cpp.package|host|windows/amd64|root|llama.cpp.cpu",
		DependencyFamily: "native-engine-package.llama",
		DependencyId:     "llama.cpp.package",
		Confirmed:        true,
		ConsumerScope:    "llama.cpp.cpu",
	})
	if err != nil || repairResponse.GetJob().GetJobId() == "" || !localService.repairDependencyJobBound {
		t.Fatalf("RepairLocalEnvironmentDependency protected carrier = (%+v, %v), bound=%v", repairResponse, err, localService.repairDependencyJobBound)
	}
	_, err = localClient.ListModelAssets(machineContext, &runtimev1.ListModelAssetsRequest{})
	if err != nil || !localService.modelAssetsCalled || !localService.ownerTokenBound {
		t.Fatalf("ListModelAssets protected carrier: called=%v owner_token=%v err=%v", localService.modelAssetsCalled, localService.ownerTokenBound, err)
	}
	projection, err := auditClient.ListDesktopAuditEvents(machineContext, &runtimev1.ListDesktopAuditEventsRequest{})
	if err != nil || projection.GetNextPageToken() != "" || !auditService.projectionCalled || !auditService.authorizationDecisionBound {
		t.Fatalf("ListDesktopAuditEvents protected carrier: called=%v decision=%v response=%+v err=%v", auditService.projectionCalled, auditService.authorizationDecisionBound, projection, err)
	}
	_, err = auditClient.ListAuditEvents(context.Background(), &runtimev1.ListAuditEventsRequest{})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH || auditService.rawCalled {
		t.Fatalf("raw ListAuditEvents escaped protected deny: reason=%v present=%v called=%v err=%v", reason, ok, auditService.rawCalled, err)
	}
	accountStream, err := accountClient.SubscribeAccountSessionEvents(context.Background(), &runtimev1.SubscribeAccountSessionEventsRequest{})
	if err != nil {
		t.Fatalf("SubscribeAccountSessionEvents protected carrier: %v", err)
	}
	if _, err := accountStream.Recv(); err != nil || !accountService.subscriptionBound {
		t.Fatalf("SubscribeAccountSessionEvents protected carrier = (%v), bound=%v", err, accountService.subscriptionBound)
	}
	appClient := runtimev1.NewRuntimeAppServiceClient(clientConn)
	localAppLaunch, err := appClient.PrepareLocalAppLaunch(context.Background(), &runtimev1.PrepareLocalAppLaunchRequest{})
	if err != nil || localAppLaunch.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED || !appService.localAppLaunchBound {
		t.Fatalf("PrepareLocalAppLaunch protected carrier = (%+v, %v), bound=%v", localAppLaunch, err, appService.localAppLaunchBound)
	}
	if err := rpcRegistry.CloseRootAdmission(context.Background()); err != nil {
		t.Fatalf("close protected RPC root admission: %v", err)
	}
	formalAdmission.calls = nil
	accountContext := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker,
		"x-nimi-app-id", envelope.ProtectedDesktopAppID,
	))
	agentClient := runtimev1.NewRuntimeAgentServiceClient(clientConn)
	if _, err = agentClient.GetLocalAppAgentManagerSnapshot(accountContext, &runtimev1.GetLocalAppAgentManagerSnapshotRequest{}); status.Code(err) != codes.Unavailable || len(formalAdmission.calls) != 0 {
		t.Fatalf("closed root admission reached protected formal App owner: calls=%v err=%v", formalAdmission.calls, err)
	}
	localService.productControlBound = false
	productControlResponse, err = localClient.GetProductControlRecord(machineContext, &runtimev1.GetProductControlRecordRequest{})
	if err != nil || productControlResponse.GetJson() == "" || !localService.productControlBound {
		t.Fatalf("Product Control observation did not cross prepared handoff = (%+v, %v), bound=%v", productControlResponse, err, localService.productControlBound)
	}
	localService.modelAssetsCalled = false
	if _, err = localClient.ListModelAssets(machineContext, &runtimev1.ListModelAssetsRequest{}); status.Code(err) != codes.Unavailable || localService.modelAssetsCalled {
		t.Fatalf("root-bound protected Desktop RPC crossed prepared handoff: called=%v err=%v", localService.modelAssetsCalled, err)
	}
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE {
		t.Fatalf("root admission refusal must preserve the protected channel: %v", err)
	}
	runtimeControlClient := runtimev1.NewRuntimeServiceControlServiceClient(clientConn)
	if _, err = runtimeControlClient.RequestRuntimeRestart(context.Background(), &runtimev1.RequestRuntimeRestartRequest{}); status.Code(err) != codes.Unavailable || runtimeControlService.restartCalls != 0 {
		t.Fatalf("Runtime restart crossed protected admission before commit: calls=%d err=%v", runtimeControlService.restartCalls, err)
	}
	rpcRegistry.CommitRootHandoff()
	restartResponse, err := runtimeControlClient.RequestRuntimeRestart(context.Background(), &runtimev1.RequestRuntimeRestartRequest{})
	if err != nil || !restartResponse.GetAccepted() || runtimeControlService.restartCalls != 1 {
		t.Fatalf("Runtime restart after commit = (%+v, %v), calls=%d", restartResponse, err, runtimeControlService.restartCalls)
	}
	if err := clientConn.Close(); err != nil {
		t.Fatalf("close protected Desktop client: %v", err)
	}
	revokedContext := protectedlocal.ContextWithDesktopConnection(context.Background(), connection)
	deadline := time.Now().Add(2 * time.Second)
	for {
		err := manager.AuthorizeContext(revokedContext, protectedlocal.RoleDesktopAccountHost)
		if protectedlocal.IsReason(err, protectedlocal.ReasonDesktopProcessVerificationUnavailable) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("protected connection remained authorized after transport close: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

type protectedDesktopRuntimeControlTestService struct {
	runtimev1.UnimplementedRuntimeServiceControlServiceServer
	restartCalls int
}

func (service *protectedDesktopRuntimeControlTestService) RequestRuntimeRestart(context.Context, *runtimev1.RequestRuntimeRestartRequest) (*runtimev1.RequestRuntimeRestartResponse, error) {
	service.restartCalls++
	return &runtimev1.RequestRuntimeRestartResponse{Accepted: true, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func TestGeneratedFirstPartyProfilesResolveExactMarkerMethodAndKind(t *testing.T) {
	profiles := []struct {
		profileID string
		marker    string
		role      protectedlocal.OriginRole
		account   bool
	}{
		{protectedlocal.DesktopMachineProductProfileID, protectedlocal.DesktopMachineProductNativeMarker, protectedlocal.RoleVerifiedDesktopProcess, false},
		{protectedlocal.DesktopAccountProductProfileID, protectedlocal.DesktopAccountProductNativeMarker, protectedlocal.RoleDesktopAccountHost, true},
	}
	for _, profile := range profiles {
		for _, method := range protectedlocal.FirstPartyProfileMethods(profile.profileID) {
			ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
				protectedFirstPartyProfileMetadata, profile.marker,
				"x-nimi-app-id", envelope.ProtectedDesktopAppID,
			))
			resolved, ok, err := resolveProtectedFirstPartyProfile(ctx, method.MethodID, method.Kind)
			if err != nil || !ok || resolved.profileID != profile.profileID || resolved.role != profile.role || resolved.account != profile.account {
				t.Fatalf("resolve %s %s = (%+v, %v, %v)", profile.profileID, method.MethodID, resolved, ok, err)
			}
			wrongKind := protectedlocal.FirstPartyMethodUnary
			if method.Kind == protectedlocal.FirstPartyMethodUnary {
				wrongKind = protectedlocal.FirstPartyMethodServerStream
			}
			if _, _, err := resolveProtectedFirstPartyProfile(ctx, method.MethodID, wrongKind); status.Code(err) != codes.PermissionDenied {
				t.Fatalf("kind drift for %s was not denied: %v", method.MethodID, err)
			}
		}
	}
	wrongApp := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopMachineProductNativeMarker,
		"x-nimi-app-id", "renderer-selected",
	))
	if _, _, err := resolveProtectedFirstPartyProfile(wrongApp, "/nimi.runtime.v1.RuntimeLocalService/ListModelAssets", protectedlocal.FirstPartyMethodUnary); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("wrong app marker was not denied: %v", err)
	}
	accountProfile := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker,
		"x-nimi-app-id", envelope.ProtectedDesktopAppID,
	))
	for _, method := range []string{
		"/nimi.runtime.v1.RuntimeAppPackageService/PrepareLocalAppPackage",
		"/nimi.runtime.v1.RuntimeAppPackageService/GetAppPackageInfo",
		"/nimi.runtime.v1.RuntimeAppPackageService/DiscardLocalAppPackage",
		"/nimi.runtime.v1.RuntimeAppPackageService/StartLocalAppPackageInstall",
		"/nimi.runtime.v1.RuntimeAppPackageService/StartLocalAppPackageUpdate",
		"/nimi.runtime.v1.RuntimeAppPackageService/PauseAppPackageJob",
		"/nimi.runtime.v1.RuntimeAppPackageService/ResumeAppPackageJob",
		"/nimi.runtime.v1.RuntimeAppPackageService/ReorderAppPackageJob",
	} {
		if _, _, err := resolveProtectedFirstPartyProfile(accountProfile, method, protectedlocal.FirstPartyMethodUnary); status.Code(err) != codes.PermissionDenied {
			t.Fatalf("account profile admitted machine App control %s: %v", method, err)
		}
	}
}

func TestDesktopAccountProfileAdmitsTypedExternalAIHostScenarioStream(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	invalidated := make(chan struct{})
	ctx := protectedAccountProfileTestContext(connection)
	reached := false
	err := newStreamProtectedDesktopTransportInterceptor(manager, &protectedAccountPrincipalTestProvider{invalidated: invalidated})(nil, &recordingServerStream{ctx: ctx}, &grpc.StreamServerInfo{
		FullMethod:     "/nimi.runtime.v1.RuntimeAiService/StreamScenario",
		IsServerStream: true,
	}, func(_ any, protectedStream grpc.ServerStream) error {
		reached = true
		principal, ok := protectedprincipal.FromContext(protectedStream.Context())
		if !ok || principal.ProfileID != protectedlocal.DesktopAccountProductProfileID || principal.AccountID != "account-protected" {
			return status.Error(codes.Internal, "account principal missing")
		}
		return nil
	})
	if err != nil || !reached {
		t.Fatalf("typed external AI host Scenario stream reached=%v error=%v", reached, err)
	}
}

func TestDesktopAgentConfigureUsesFormalAppAdmission(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	provider := &protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})}
	admission := &recordingFormalAppAdmission{}
	reached := false
	_, err := newUnaryProtectedDesktopTransportInterceptor(manager, provider, nil, admission)(
		protectedAccountProfileTestContext(connection),
		&runtimev1.GetLocalAppAgentManagerSnapshotRequest{AgentHandle: "agent_ref_test"},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentManagerSnapshot"},
		func(callContext context.Context, _ any) (any, error) {
			reached = true
			decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext)
			if !ok || decision.AppID != envelope.ProtectedDesktopAppID ||
				decision.Operation != accountservice.LocalAppOperationManagerSnapshot ||
				!strings.HasPrefix(decision.RegisteredAppSubject, "ras_v1_") ||
				strings.HasPrefix(decision.RegisteredAppSubject, "protected-product:") {
				t.Fatalf("Desktop formal App decision = %+v ok=%v", decision, ok)
			}
			return &runtimev1.GetLocalAppAgentManagerSnapshotResponse{}, nil
		},
	)
	if err != nil || !reached || len(admission.calls) != 1 {
		t.Fatalf("Desktop formal App admission reached=%v calls=%v err=%v", reached, admission.calls, err)
	}
	if len(admission.bindingSlots) != 1 || admission.bindingSlots[0] != protectedlocal.DesktopAccountProductProfileID {
		t.Fatalf("Desktop formal App binding slots = %v", admission.bindingSlots)
	}
}

func TestDesktopAccountProfileInvalidationCancelsUnaryBeforeLaterMutation(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	connectionContext := protectedlocal.ContextWithDesktopConnection(context.Background(), connection)
	if _, err := manager.Open(connectionContext); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	invalidated := make(chan struct{})
	provider := &protectedAccountPrincipalTestProvider{invalidated: invalidated}
	ctx := protectedAccountProfileTestContext(connection)
	started := make(chan struct{})
	result := make(chan error, 1)
	interceptor := newUnaryProtectedDesktopTransportInterceptor(manager, provider, nil)
	go func() {
		_, err := interceptor(ctx, &runtimev1.ListAgentsRequest{}, &grpc.UnaryServerInfo{
			FullMethod: "/nimi.runtime.v1.RuntimeAgentService/ListAgents",
		}, func(callContext context.Context, _ any) (any, error) {
			principal, ok := protectedprincipal.FromContext(callContext)
			if !ok || principal.ProfileID != protectedlocal.DesktopAccountProductProfileID || principal.AccountID != "account-protected" {
				return nil, status.Error(codes.Internal, "account principal missing")
			}
			close(started)
			<-callContext.Done()
			return nil, callContext.Err()
		})
		result <- err
	}()
	<-started
	close(invalidated)
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("account invalidation result = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("account invalidation did not cancel in-flight unary")
	}
}

func TestDesktopAccountProductAIConfigBindsExactAdmittedAppOwner(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	provider := &protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})}
	ctx := protectedAccountProfileTestContext(connection)
	admissionCalls := 0
	interceptor := newUnaryProtectedDesktopTransportInterceptor(manager, provider, func(_ context.Context, appID string) bool {
		admissionCalls++
		return appID == "acme.widget"
	})
	request := &runtimev1.GetAppAIConfigRequest{Owner: &runtimev1.AIConfigOwner{
		Owner: &runtimev1.AIConfigOwner_App{App: &runtimev1.AIConfigAppOwner{AppId: "acme.widget"}},
	}}
	reached := false
	_, err := interceptor(ctx, request, &grpc.UnaryServerInfo{
		FullMethod: "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig",
	}, func(callContext context.Context, _ any) (any, error) {
		reached = true
		if appID, ok := protectedprincipal.AuthorizedAppOwnerDecisionFromContext(callContext); !ok || appID != "acme.widget" {
			t.Fatalf("authorized App owner decision = %q, %v", appID, ok)
		}
		if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext); ok {
			t.Fatalf("Desktop App AIConfig was demoted to Local App semantics: %+v", decision)
		}
		return &runtimev1.GetAppAIConfigResponse{}, nil
	})
	if err != nil || !reached || admissionCalls != 1 {
		t.Fatalf("admitted App owner = reached=%v calls=%d err=%v", reached, admissionCalls, err)
	}

	optionsRequest := &runtimev1.ListAppAIConfigOptionsRequest{
		Owner: request.Owner,
		Query: &runtimev1.ListAppAIConfigOptionsRequest_LocalLoadouts{
			LocalLoadouts: &runtimev1.AIConfigLocalLoadoutOptionsQuery{CapabilityContract: "text.generate"},
		},
	}
	reached = false
	_, err = interceptor(ctx, optionsRequest, &grpc.UnaryServerInfo{
		FullMethod: "/nimi.runtime.v1.RuntimeAiService/ListAppAIConfigOptions",
	}, func(callContext context.Context, _ any) (any, error) {
		reached = true
		if appID, ok := protectedprincipal.AuthorizedAppOwnerDecisionFromContext(callContext); !ok || appID != "acme.widget" {
			t.Fatalf("authorized options App owner decision = %q, %v", appID, ok)
		}
		if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext); ok {
			t.Fatalf("Desktop App AIConfig options were demoted to Local App semantics: %+v", decision)
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{}, nil
	})
	if err != nil || !reached || admissionCalls != 2 {
		t.Fatalf("admitted App options owner = reached=%v calls=%d err=%v", reached, admissionCalls, err)
	}

	overwriteRequest := &runtimev1.OverwriteAppAIConfigRequest{Config: &runtimev1.AIConfig{Owner: request.Owner}}
	reached = false
	_, err = interceptor(ctx, overwriteRequest, &grpc.UnaryServerInfo{
		FullMethod: "/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig",
	}, func(callContext context.Context, _ any) (any, error) {
		reached = true
		if appID, ok := protectedprincipal.AuthorizedAppOwnerDecisionFromContext(callContext); !ok || appID != "acme.widget" {
			t.Fatalf("authorized overwrite App owner decision = %q, %v", appID, ok)
		}
		if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext); ok {
			t.Fatalf("Desktop App AIConfig overwrite was demoted to Local App semantics: %+v", decision)
		}
		return &runtimev1.OverwriteAppAIConfigResponse{}, nil
	})
	if err != nil || !reached || admissionCalls != 3 {
		t.Fatalf("admitted App overwrite owner = reached=%v calls=%d err=%v", reached, admissionCalls, err)
	}

	request.Owner.GetApp().AppId = "nimi.unknown"
	reached = false
	_, err = interceptor(ctx, request, &grpc.UnaryServerInfo{
		FullMethod: "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig",
	}, func(context.Context, any) (any, error) {
		reached = true
		return &runtimev1.GetAppAIConfigResponse{}, nil
	})
	if status.Code(err) != codes.PermissionDenied || reached {
		t.Fatalf("unadmitted App owner reached handler: reached=%v err=%v", reached, err)
	}
}

func TestDesktopSelfAIConfigUsesOwnerFreeFormalAppAdmission(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	provider := &protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})}
	admission := &recordingFormalAppAdmission{}
	reached := false
	_, err := newUnaryProtectedDesktopTransportInterceptor(manager, provider, nil, admission)(
		protectedAccountProfileTestContext(connection),
		&runtimev1.GetAppAIConfigRequest{},
		&grpc.UnaryServerInfo{FullMethod: "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig"},
		func(callContext context.Context, _ any) (any, error) {
			reached = true
			decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(callContext)
			if !ok || decision.AppID != envelope.ProtectedDesktopAppID ||
				decision.Operation != accountservice.LocalAppOperationAppAIConfigRead {
				t.Fatalf("Desktop self AIConfig decision = %+v ok=%v", decision, ok)
			}
			if _, ok := protectedprincipal.AuthorizedAppOwnerDecisionFromContext(callContext); ok {
				t.Fatal("Desktop self AIConfig received a projected-owner manager decision")
			}
			return &runtimev1.GetAppAIConfigResponse{}, nil
		},
	)
	if err != nil || !reached || len(admission.calls) != 1 {
		t.Fatalf("Desktop self formal AIConfig reached=%v calls=%v err=%v", reached, admission.calls, err)
	}
}

func TestDesktopAccountProfileInvalidationCancelsStreamBeforeLaterEvent(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	invalidated := make(chan struct{})
	provider := &protectedAccountPrincipalTestProvider{invalidated: invalidated}
	stream := &recordingServerStream{ctx: protectedAccountProfileTestContext(connection)}
	started := make(chan struct{})
	result := make(chan error, 1)
	interceptor := newStreamProtectedDesktopTransportInterceptor(manager, provider)
	go func() {
		result <- interceptor(nil, stream, &grpc.StreamServerInfo{
			FullMethod:     "/nimi.runtime.v1.RuntimeAppService/SubscribeAppMessages",
			IsServerStream: true,
		}, func(_ any, protectedStream grpc.ServerStream) error {
			principal, ok := protectedprincipal.FromContext(protectedStream.Context())
			if !ok || principal.ProfileID != protectedlocal.DesktopAccountProductProfileID || principal.AccountID != "account-protected" {
				return status.Error(codes.Internal, "account principal missing")
			}
			close(started)
			<-protectedStream.Context().Done()
			return protectedStream.Context().Err()
		})
	}()
	<-started
	close(invalidated)
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("account stream invalidation result = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("account invalidation did not cancel in-flight stream")
	}
}

func protectedAccountProfileTestContext(connection *protectedlocal.Connection) context.Context {
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker,
		"x-nimi-app-id", envelope.ProtectedDesktopAppID,
	))
	return peer.NewContext(ctx, &peer.Peer{AuthInfo: &protectedDesktopAuthInfo{connection: connection}})
}

type protectedAccountPrincipalTestProvider struct {
	invalidated <-chan struct{}
}

func (provider *protectedAccountPrincipalTestProvider) BindAuthenticatedRuntimeGeneration(context.Context) (*runtimev1.AccountProjection, uint64, <-chan struct{}, bool) {
	return &runtimev1.AccountProjection{AccountId: "account-protected", RealmEnvironmentId: "realm-test"}, 7, provider.invalidated, true
}

type unavailableProtectedAccountPrincipalTestProvider struct{}

func (unavailableProtectedAccountPrincipalTestProvider) BindAuthenticatedRuntimeGeneration(context.Context) (*runtimev1.AccountProjection, uint64, <-chan struct{}, bool) {
	return nil, 0, nil, false
}

type protectedDesktopAccountTestService struct {
	runtimev1.UnimplementedRuntimeAccountServiceServer
	statusBound       bool
	subscriptionBound bool
}

func (*protectedDesktopAccountTestService) BindAuthenticatedRuntimeGeneration(context.Context) (*runtimev1.AccountProjection, uint64, <-chan struct{}, bool) {
	return &runtimev1.AccountProjection{AccountId: "account-protected", RealmEnvironmentId: "realm-test"}, 1, make(chan struct{}), true
}

type protectedDesktopAuditTestService struct {
	runtimev1.UnimplementedRuntimeAuditServiceServer
	healthService              *auditservice.Service
	projectionCalled           bool
	authorizationDecisionBound bool
	rawCalled                  bool
}

func (service *protectedDesktopAuditTestService) GetRuntimeHealth(ctx context.Context, req *runtimev1.GetRuntimeHealthRequest) (*runtimev1.GetRuntimeHealthResponse, error) {
	return service.healthService.GetRuntimeHealth(ctx, req)
}

func (s *protectedDesktopAuditTestService) ListDesktopAuditEvents(ctx context.Context, _ *runtimev1.ListDesktopAuditEventsRequest) (*runtimev1.ListDesktopAuditEventsResponse, error) {
	s.projectionCalled = true
	s.authorizationDecisionBound = envelope.HasValidatedProtectedCapability(
		ctx,
		envelope.ProtectedDesktopAppID,
		envelope.ProtectedDesktopAuditReadCapability,
	)
	return &runtimev1.ListDesktopAuditEventsResponse{}, nil
}

func (s *protectedDesktopAuditTestService) ListAuditEvents(context.Context, *runtimev1.ListAuditEventsRequest) (*runtimev1.ListAuditEventsResponse, error) {
	s.rawCalled = true
	return &runtimev1.ListAuditEventsResponse{}, nil
}

type protectedDesktopLocalTestService struct {
	runtimev1.UnimplementedRuntimeLocalServiceServer
	productControlBound       bool
	environmentPlanApplyBound bool
	dependencyJobBound        bool
	cancelDependencyJobBound  bool
	retryDependencyJobBound   bool
	repairDependencyJobBound  bool
	modelAssetsCalled         bool
	ownerTokenBound           bool
}

func (service *protectedDesktopLocalTestService) GetProductControlRecord(ctx context.Context, _ *runtimev1.GetProductControlRecordRequest) (*runtimev1.ProductControlProjectionJson, error) {
	_, service.productControlBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.ProductControlProjectionJson{Json: `{"state":"ready_for_use"}`}, nil
}

func (service *protectedDesktopLocalTestService) ApplyLocalEnvironmentPlan(ctx context.Context, _ *runtimev1.ApplyLocalEnvironmentPlanRequest) (*runtimev1.ApplyLocalEnvironmentPlanResponse, error) {
	_, service.environmentPlanApplyBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.ApplyLocalEnvironmentPlanResponse{
		Plan: &runtimev1.LocalEnvironmentPlan{PlanId: "localenv_plan_protected"},
	}, nil
}

func (service *protectedDesktopLocalTestService) StartLocalEnvironmentDependencyJob(ctx context.Context, _ *runtimev1.StartLocalEnvironmentDependencyJobRequest) (*runtimev1.StartLocalEnvironmentDependencyJobResponse, error) {
	_, service.dependencyJobBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.StartLocalEnvironmentDependencyJobResponse{
		Job: &runtimev1.LocalEnvironmentDependencyJob{JobId: "dependency-job-protected"},
	}, nil
}

func (service *protectedDesktopLocalTestService) CancelLocalEnvironmentDependencyJob(ctx context.Context, _ *runtimev1.CancelLocalEnvironmentDependencyJobRequest) (*runtimev1.CancelLocalEnvironmentDependencyJobResponse, error) {
	_, service.cancelDependencyJobBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.CancelLocalEnvironmentDependencyJobResponse{
		Job: &runtimev1.LocalEnvironmentDependencyJob{JobId: "dependency-job-canceled"},
	}, nil
}

func (service *protectedDesktopLocalTestService) RetryLocalEnvironmentDependencyJob(ctx context.Context, _ *runtimev1.RetryLocalEnvironmentDependencyJobRequest) (*runtimev1.RetryLocalEnvironmentDependencyJobResponse, error) {
	_, service.retryDependencyJobBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.RetryLocalEnvironmentDependencyJobResponse{
		Job: &runtimev1.LocalEnvironmentDependencyJob{JobId: "dependency-job-retried"},
	}, nil
}

func (service *protectedDesktopLocalTestService) RepairLocalEnvironmentDependency(ctx context.Context, _ *runtimev1.RepairLocalEnvironmentDependencyRequest) (*runtimev1.RepairLocalEnvironmentDependencyResponse, error) {
	_, service.repairDependencyJobBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.RepairLocalEnvironmentDependencyResponse{
		Job: &runtimev1.LocalEnvironmentDependencyJob{JobId: "dependency-job-repaired"},
	}, nil
}

func (service *protectedDesktopLocalTestService) ListModelAssets(ctx context.Context, _ *runtimev1.ListModelAssetsRequest) (*runtimev1.ListModelAssetsResponse, error) {
	service.modelAssetsCalled = true
	_, service.ownerTokenBound = rpcctx.ProtectedConnectionOwnerTokenFromContext(ctx)
	return &runtimev1.ListModelAssetsResponse{}, nil
}

func (service *protectedDesktopAccountTestService) GetAccountSessionStatus(ctx context.Context, _ *runtimev1.GetAccountSessionStatusRequest) (*runtimev1.GetAccountSessionStatusResponse, error) {
	_, service.statusBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.GetAccountSessionStatusResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (service *protectedDesktopAccountTestService) SubscribeAccountSessionEvents(_ *runtimev1.SubscribeAccountSessionEventsRequest, stream runtimev1.RuntimeAccountService_SubscribeAccountSessionEventsServer) error {
	_, service.subscriptionBound = protectedlocal.DesktopConnectionFromContext(stream.Context())
	return stream.Send(&runtimev1.AccountSessionEvent{
		DeliveryKind: runtimev1.AccountSessionDeliveryKind_ACCOUNT_SESSION_DELIVERY_KIND_SNAPSHOT,
		Snapshot: &runtimev1.AccountSessionSnapshot{
			ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
			AccountReasonCode: runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED,
		},
	})
}

type protectedDesktopAppTestService struct {
	runtimev1.UnimplementedRuntimeAppServiceServer
	localAppLaunchBound bool
}

func (service *protectedDesktopAppTestService) PrepareLocalAppLaunch(ctx context.Context, _ *runtimev1.PrepareLocalAppLaunchRequest) (*runtimev1.PrepareLocalAppLaunchResponse, error) {
	_, service.localAppLaunchBound = protectedlocal.DesktopConnectionFromContext(ctx)
	return &runtimev1.PrepareLocalAppLaunchResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

type protectedDesktopTestListener struct {
	*bufconn.Listener
	connection *protectedlocal.Connection
}

func (listener *protectedDesktopTestListener) Accept() (net.Conn, error) {
	connection, err := listener.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return wrapProtectedDesktopNetConn(connection, listener.connection), nil
}

type protectedDesktopOneShotListener struct {
	connection net.Conn
	closed     bool
}

func (listener *protectedDesktopOneShotListener) Accept() (net.Conn, error) {
	if listener.closed || listener.connection == nil {
		return nil, net.ErrClosed
	}
	listener.closed = true
	return listener.connection, nil
}

func (listener *protectedDesktopOneShotListener) Close() error {
	listener.closed = true
	if listener.connection == nil {
		return nil
	}
	return listener.connection.Close()
}

func (*protectedDesktopOneShotListener) Addr() net.Addr {
	return protectedDesktopTestAddress("ordinary-test-listener")
}

type protectedDesktopTestAddress string

func (address protectedDesktopTestAddress) Network() string { return "protected-desktop-test" }
func (address protectedDesktopTestAddress) String() string  { return string(address) }

type protectedRPCFixtureLiveness struct {
	revoked chan struct{}
	once    sync.Once
}

func (liveness *protectedRPCFixtureLiveness) Revoked() <-chan struct{} { return liveness.revoked }
func (liveness *protectedRPCFixtureLiveness) Close() error {
	liveness.once.Do(func() { close(liveness.revoked) })
	return nil
}

type protectedRPCFixtureVerifier struct {
	peers protectedlocal.VerifiedDesktopPeers
}

func (verifier protectedRPCFixtureVerifier) VerifyDesktopPeers(context.Context) (protectedlocal.VerifiedDesktopPeers, error) {
	return verifier.peers, nil
}

func newProtectedRPCFixture(t *testing.T) (*protectedlocal.DesktopSessionManager, *protectedlocal.Connection) {
	t.Helper()
	directory := t.TempDir()
	anchor, err := protectedlocal.NewFileAnchorStore(
		filepath.Join(directory, "protected_local.anchor"),
		bytes.Repeat([]byte{0xc1}, protectedlocal.IdentifierBytes),
	)
	if err != nil {
		t.Fatalf("new protected transport anchor: %v", err)
	}
	ledger, err := protectedlocal.OpenLedger(context.Background(), protectedlocal.LedgerOptions{
		Path:         filepath.Join(directory, protectedlocal.LedgerFilename),
		AnchorStore:  anchor,
		RecordMACKey: bytes.Repeat([]byte{0xc2}, protectedlocal.IdentifierBytes),
		Random:       rand.Reader,
	})
	if err != nil {
		t.Fatalf("open protected transport ledger: %v", err)
	}
	t.Cleanup(func() { _ = ledger.Close() })
	bootEpoch, err := ledger.StartRuntime(context.Background())
	if err != nil {
		t.Fatalf("start protected transport Runtime: %v", err)
	}
	manager, err := protectedlocal.NewDesktopSessionManager(bootEpoch, rand.Reader)
	if err != nil {
		t.Fatalf("new protected transport session manager: %v", err)
	}
	liveness := &protectedRPCFixtureLiveness{revoked: make(chan struct{})}
	connection, err := protectedlocal.EstablishDesktopConnection(context.Background(), protectedRPCFixtureVerifier{peers: protectedlocal.VerifiedDesktopPeers{
		Client: protectedlocal.ProcessTuple{
			OS:                          protectedlocal.OSWindows,
			PID:                         7301,
			CreationMarker:              "protected-transport-desktop",
			OSLoginSession:              "protected-transport-logon",
			SecurityPrincipal:           "protected-transport-user",
			CanonicalExecutableIdentity: "protected-transport-desktop-file",
			ExecutableDigest:            protectedTestIdentifier(0xc3),
			ExecutableTrustSetID:        "nimi-desktop-protected-transport-test-v1",
		},
		Server: protectedlocal.ProcessTuple{
			OS:                          protectedlocal.OSWindows,
			PID:                         8301,
			CreationMarker:              "protected-transport-runtime",
			OSLoginSession:              "service-session-0",
			SecurityPrincipal:           "NT SERVICE/NimiRuntimeProtectedTransportTest",
			CanonicalExecutableIdentity: "protected-transport-runtime-file",
			ExecutableDigest:            protectedTestIdentifier(0xc4),
			ExecutableTrustSetID:        "nimi-runtime-protected-transport-test-v1",
		},
		ClientLiveness:     liveness,
		RuntimeBootEpoch:   bootEpoch,
		EndpointInstanceID: protectedTestIdentifier(0xc5),
		TranscriptNonce:    protectedTestIdentifier(0xc6),
	}}, rand.Reader)
	if err != nil {
		t.Fatalf("establish protected transport connection: %v", err)
	}
	t.Cleanup(connection.Revoke)
	return manager, connection
}

func protectedTestIdentifier(value byte) protectedlocal.Identifier {
	var identifier protectedlocal.Identifier
	for index := range identifier {
		identifier[index] = value
	}
	return identifier
}

var _ net.Listener = (*protectedDesktopTestListener)(nil)

func TestRetiredProfileCannotInheritDesktopAccess(t *testing.T) {
	const method = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentManagerSnapshot"
	for _, md := range []metadata.MD{
		metadata.Pairs(protectedBundledProfileMetadata, "zhiyu-v1", "x-nimi-app-id", "nimi.zhiyu"),
		metadata.Pairs(protectedBundledProfileMetadata, "zhiyu-v1", "x-nimi-app-id", envelope.ProtectedDesktopAppID, protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker),
	} {
		ctx := metadata.NewIncomingContext(t.Context(), md)
		if _, matched, err := resolveProtectedFirstPartyProfile(ctx, method, protectedlocal.FirstPartyMethodUnary); matched || status.Code(err) != codes.PermissionDenied {
			t.Fatalf("retired profile received Desktop access: %v %v", matched, err)
		}
	}
}

func TestProtectedDesktopStreamAdmitsUploadArtifactWithOwnerAuthz(t *testing.T) {
	if protectedDesktopUnaryMethodAllowed(protectedUploadArtifactMethod) {
		t.Fatal("UploadArtifact must not be admitted on the unary Desktop transport path")
	}
	if !protectedDesktopStreamMethodAllowed(protectedUploadArtifactMethod) {
		t.Fatal("UploadArtifact must be admitted on the protected Desktop stream transport")
	}

	manager, connection := newProtectedRPCFixture(t)
	_, foreignConnection := newProtectedRPCFixture(t)
	invalidated := make(chan struct{})
	provider := &protectedAccountPrincipalTestProvider{invalidated: invalidated}
	info := &grpc.StreamServerInfo{FullMethod: protectedUploadArtifactMethod, IsClientStream: true}

	// 1. Unauthenticated / non-protected peer is rejected before handler execution.
	called := false
	err := newStreamProtectedDesktopTransportInterceptor(manager, provider)(
		nil,
		&recordingServerStream{ctx: context.Background()},
		info,
		func(any, grpc.ServerStream) error { called = true; return nil },
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED || called {
		t.Fatalf("unauthenticated UploadArtifact = (%v, ok=%v, called=%v), want DESKTOP_CONTROL_TRANSPORT_REQUIRED", reason, ok, called)
	}

	// 2. Verified Desktop connection without an open Desktop session is rejected.
	verifiedCtx := peer.NewContext(context.Background(), &peer.Peer{AuthInfo: &protectedDesktopAuthInfo{connection: connection}})
	err = newStreamProtectedDesktopTransportInterceptor(manager, provider)(
		nil,
		&recordingServerStream{ctx: verifiedCtx},
		info,
		func(any, grpc.ServerStream) error { called = true; return nil },
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH || called {
		t.Fatalf("UploadArtifact without open Desktop session = (%v, ok=%v, called=%v), want PROTECTED_ORIGIN_ROLE_MISMATCH", reason, ok, called)
	}

	// Open the Desktop session for `connection`.
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}

	// 3. Foreign verified connection that does not own the open Desktop session is rejected.
	foreignCtx := peer.NewContext(context.Background(), &peer.Peer{AuthInfo: &protectedDesktopAuthInfo{connection: foreignConnection}})
	err = newStreamProtectedDesktopTransportInterceptor(manager, provider)(
		nil,
		&recordingServerStream{ctx: foreignCtx},
		info,
		func(any, grpc.ServerStream) error { called = true; return nil },
	)
	if err == nil || called {
		t.Fatalf("foreign Desktop connection admitted for UploadArtifact: err=%v called=%v", err, called)
	}

	// 4. Open Desktop session without an authenticated account principal is rejected.
	err = newStreamProtectedDesktopTransportInterceptor(manager, unavailableProtectedAccountPrincipalTestProvider{})(
		nil,
		&recordingServerStream{ctx: verifiedCtx},
		info,
		func(any, grpc.ServerStream) error { called = true; return nil },
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED || called {
		t.Fatalf("UploadArtifact without account principal = (%v, ok=%v, called=%v), want PRINCIPAL_UNAUTHORIZED", reason, ok, called)
	}

	// 5. Verified Desktop connection with open session + authenticated account principal is admitted
	// with real owner principal, authn identity, and protected connection owner token bound.
	var capturedCtx context.Context
	var capturedStream grpc.ServerStream
	err = newStreamProtectedDesktopTransportInterceptor(manager, provider)(
		nil,
		&recordingServerStream{ctx: verifiedCtx},
		info,
		func(_ any, stream grpc.ServerStream) error {
			called = true
			capturedStream = stream
			capturedCtx = stream.Context()
			return nil
		},
	)
	if err != nil || !called || capturedCtx == nil {
		t.Fatalf("authorized protected Desktop UploadArtifact failed: err=%v called=%v", err, called)
	}
	principal, ok := protectedprincipal.FromContext(capturedCtx)
	if !ok || principal.AccountID != "account-protected" {
		t.Fatalf("UploadArtifact missing bound account principal: ok=%v principal=%+v", ok, principal)
	}
	identity := authn.IdentityFromContext(capturedCtx)
	if identity == nil || identity.SubjectUserID != "account-protected" {
		t.Fatalf("UploadArtifact missing bound authn identity: %+v", identity)
	}
	if _, ok := rpcctx.ProtectedConnectionOwnerTokenFromContext(capturedCtx); !ok {
		t.Fatal("UploadArtifact missing bound protected connection owner token")
	}

	// 6. Revoking the account principal invalidates subsequent RecvMsg on the client stream.
	close(invalidated)
	if recvErr := capturedStream.RecvMsg(nil); recvErr == nil {
		t.Fatal("expected RecvMsg to fail closed after account principal invalidation")
	} else if reason, ok := grpcerr.ExtractReasonCode(recvErr); !ok || reason != runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED {
		t.Fatalf("RecvMsg after invalidation reason = (%v, ok=%v), want PRINCIPAL_UNAUTHORIZED", reason, ok)
	}
}

func TestWithAuthorizedAppOwnerDecisionAccountDefaultManagerOnly(t *testing.T) {
	req := &runtimev1.GetAppAIConfigRequest{
		Owner: &runtimev1.AIConfigOwner{
			Owner: &runtimev1.AIConfigOwner_AccountDefault{
				AccountDefault: &runtimev1.AIConfigAccountDefaultOwner{},
			},
		},
	}
	if !desktopManagedAppAIConfigAssertion(req, envelope.ProtectedDesktopAppID) {
		t.Fatal("desktopManagedAppAIConfigAssertion failed to route account_default to manager path")
	}

	// Non-manager protected principal must be rejected.
	nonMgr := protectedprincipal.New(
		"app.example", "app.profile", "app.profile",
		&runtimev1.AccountProjection{AccountId: "acct-1", RealmEnvironmentId: "realm-1"},
		1, [32]byte{1}, make(chan struct{}),
	)
	if _, err := withAuthorizedAppOwnerDecision(protectedprincipal.With(context.Background(), nonMgr), "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig", req, nil); err == nil {
		t.Fatal("non-manager principal admitted for account_default owner")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED {
		t.Fatalf("non-manager reason = (%v, ok=%v), want PRINCIPAL_UNAUTHORIZED", reason, ok)
	}

	// Desktop owner manager principal is admitted cleanly.
	mgr := protectedprincipal.NewDesktopAccountProduct(
		&runtimev1.AccountProjection{AccountId: "acct-1", RealmEnvironmentId: "realm-1"},
		1, [32]byte{1}, make(chan struct{}),
	)
	if _, err := withAuthorizedAppOwnerDecision(protectedprincipal.With(context.Background(), mgr), "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig", req, nil); err != nil {
		t.Fatalf("manager principal rejected for account_default owner: %v", err)
	}
}

func TestProtectedServerWithoutHealthOwnerSyncsCleanly(t *testing.T) {
	srv := &Server{}
	// SyncServingState on nil healthServer must not panic.
	srv.SyncServingState()
}

type protectedDesktopLargeInlineTestService struct {
	runtimev1.UnimplementedRuntimeAiServiceServer
	receivedBytes int
}

func (s *protectedDesktopLargeInlineTestService) UploadLocalAppArtifact(
	_ context.Context,
	req *runtimev1.UploadLocalAppArtifactRequest,
) (*runtimev1.UploadLocalAppArtifactResponse, error) {
	s.receivedBytes = len(req.GetBytes())
	return &runtimev1.UploadLocalAppArtifactResponse{ArtifactId: "art_12mib_ok"}, nil
}

func TestProtectedDesktopTransportReceives12MiBInlineMessage(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	if _, err := manager.Open(protectedlocal.ContextWithDesktopConnection(context.Background(), connection)); err != nil {
		t.Fatalf("open Desktop session: %v", err)
	}
	aiService := &protectedDesktopLargeInlineTestService{}
	formalAdmission := &recordingFormalAppAdmission{}
	server := newProtectedDesktopRPCServer(
		&runtimev1.UnimplementedRuntimeServiceControlServiceServer{},
		&runtimev1.UnimplementedRuntimeAuthServiceServer{},
		&runtimev1.UnimplementedRuntimeAccountServiceServer{},
		&runtimev1.UnimplementedRuntimeRealmRealtimeServiceServer{},
		&runtimev1.UnimplementedRuntimeAuditServiceServer{},
		&runtimev1.UnimplementedRuntimeLocalServiceServer{},
		aiService,
		&runtimev1.UnimplementedRuntimeAgentServiceServer{},
		&runtimev1.UnimplementedRuntimeConnectorServiceServer{},
		&runtimev1.UnimplementedRuntimeAppServiceServer{},
		&runtimev1.UnimplementedRuntimeDevelopmentServiceServer{},
		&runtimev1.UnimplementedRuntimeArtifactServiceServer{},
		manager,
		&protectedAccountPrincipalTestProvider{invalidated: make(chan struct{})},
		nil,
		formalAdmission,
		newActiveRPCRegistry(nil),
		nil,
	)
	baseListener := bufconn.Listen(2 * 1024 * 1024)
	listener := &protectedDesktopTestListener{Listener: baseListener, connection: connection}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(listener) }()
	t.Cleanup(func() {
		server.Stop()
		_ = baseListener.Close()
		if err := <-serveDone; err != nil {
			t.Errorf("server shutdown: %v", err)
		}
	})

	clientConn, err := grpc.DialContext(
		context.Background(),
		"passthrough:///protected-desktop-12mib",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return baseListener.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(
			grpc.MaxCallSendMsgSize(maxProtectedLocalAppRecvMessageBytes),
			grpc.MaxCallRecvMsgSize(maxGRPCSendMessageBytes),
		),
	)
	if err != nil {
		t.Fatalf("dial protected Desktop transport: %v", err)
	}
	t.Cleanup(func() { _ = clientConn.Close() })

	payload := bytes.Repeat([]byte{0x5A}, 12<<20)
	accountCtx := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopAccountProductNativeMarker,
		"x-nimi-app-id", envelope.ProtectedDesktopAppID,
	))
	resp, err := runtimev1.NewRuntimeAiServiceClient(clientConn).UploadLocalAppArtifact(accountCtx, &runtimev1.UploadLocalAppArtifactRequest{
		MimeType: "application/octet-stream",
		Bytes:    payload,
	})
	if err != nil {
		t.Fatalf("12 MiB inline unary on protected Desktop transport failed: %v", err)
	}
	if resp.GetArtifactId() != "art_12mib_ok" || aiService.receivedBytes != len(payload) {
		t.Fatalf("got artifact=%q bytes=%d, want art_12mib_ok and %d", resp.GetArtifactId(), aiService.receivedBytes, len(payload))
	}
}
