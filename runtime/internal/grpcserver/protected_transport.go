package grpcserver

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/bundledavatar"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
)

const protectedOpenDesktopSessionMethod = "/nimi.runtime.v1.RuntimeAuthService/OpenDesktopSession"
const protectedRequestRuntimeStopMethod = "/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeStop"
const protectedRequestRuntimeRestartMethod = "/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeRestart"
const protectedGetRuntimeServiceStateMethod = "/nimi.runtime.v1.RuntimeServiceControlService/GetRuntimeServiceState"
const protectedDesktopAuditProjectionMethod = "/nimi.runtime.v1.RuntimeAuditService/ListDesktopAuditEvents"
const protectedUploadArtifactMethod = "/nimi.runtime.v1.RuntimeAiService/UploadArtifact"
const protectedBundledProfileMetadata = "x-nimi-protected-bundled-profile"
const protectedFirstPartyProfileMetadata = "x-nimi-protected-first-party-profile"

type protectedAppOwnerAdmission func(context.Context, string) bool

type protectedFormalAppAdmission interface {
	AuthorizeFormalAppIngress(context.Context, string, string, protectedlocal.Identifier, localappop.Ingress) (context.Context, error)
	BindFormalAppSession(context.Context, string, string, protectedlocal.Identifier) (context.Context, func(), error)
}

func protectedDesktopUnaryMethodAllowed(method string) bool {
	if method == protectedUploadArtifactMethod {
		return false
	}
	_, allowed := protectedDesktopMethodRole(method)
	return allowed
}

func protectedDesktopStreamMethodAllowed(method string) bool {
	return method == "/nimi.runtime.v1.RuntimeAccountService/SubscribeAccountSessionEvents" ||
		method == "/nimi.runtime.v1.RuntimeRealmRealtimeService/SubscribeRealmRealtimeEvents" ||
		method == protectedUploadArtifactMethod ||
		method == "/nimi.runtime.v1.RuntimeAiRealtimeService/ReadRealtimeEvents" ||
		method == "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentRealtimeEvents" ||
		method == "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppConversationEvents" ||
		method == protectedIntegrationSnapshotsMethod ||
		method == "/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityChanges" ||
		method == "/nimi.runtime.v1.RuntimeAppActivityService/OpenAppActivity" ||
		method == "/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityOpenRequests" ||
		method == protectedAgentSessionOverviewWatchMethod ||
		method == protectedAgentSessionBrainEventsMethod ||
		method == protectedAgentBodyOutboxSubscribeMethod ||
		method == protectedAgentBodyStepStreamMethod
}

func protectedDesktopMethodRole(method string) (protectedlocal.OriginRole, bool) {
	if kind, ok := protectedlocal.FirstPartyProfileMethod(protectedlocal.DesktopMachineProductProfileID, method); ok && kind == protectedlocal.FirstPartyMethodUnary {
		return protectedlocal.RoleVerifiedDesktopProcess, true
	}
	if kind, ok := protectedlocal.FirstPartyProfileMethod(protectedlocal.DesktopAccountProductProfileID, method); ok && kind == protectedlocal.FirstPartyMethodUnary {
		return protectedlocal.RoleDesktopAccountHost, true
	}
	switch method {
	case protectedOpenDesktopSessionMethod, protectedRequestRuntimeStopMethod, protectedRequestRuntimeRestartMethod, protectedGetRuntimeServiceStateMethod:
		return protectedlocal.RoleVerifiedDesktopProcess, true
	case "/nimi.runtime.v1.RuntimeAccountService/GetAccountSessionStatus",
		"/nimi.runtime.v1.RuntimeAccountService/SubscribeAccountSessionEvents",
		"/nimi.runtime.v1.RuntimeAccountService/BeginLogin",
		"/nimi.runtime.v1.RuntimeAccountService/CompleteLogin",
		"/nimi.runtime.v1.RuntimeAccountService/RequestPresenceVerification",
		"/nimi.runtime.v1.RuntimeAccountService/InvokeRealmUnary",
		"/nimi.runtime.v1.RuntimeAccountService/Logout",
		"/nimi.runtime.v1.RuntimeAccountService/SwitchAccount",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/OpenRealmRealtimeChannel",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/AckRealmRealtimeEvents",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeSubscription",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeChannel",
		"/nimi.runtime.v1.RuntimeRealmRealtimeService/SubscribeRealmRealtimeEvents",
		protectedUploadArtifactMethod:
		return protectedlocal.RoleDesktopAccountHost, true
	case "/nimi.runtime.v1.RuntimeAppService/PrepareLocalAppLaunch",
		"/nimi.runtime.v1.RuntimeAppService/PrepareInstalledAppLaunch",
		"/nimi.runtime.v1.RuntimeAppService/CompleteAppPackageUninstall",
		"/nimi.runtime.v1.RuntimeAppService/EndInstalledAppRun",
		"/nimi.runtime.v1.RuntimeAppService/GetInstalledAppRunAccess",
		"/nimi.runtime.v1.RuntimeAppService/BindLocalAppProcess",
		"/nimi.runtime.v1.RuntimeAppService/RebindLocalAppProcess",
		"/nimi.runtime.v1.RuntimeDevelopmentService/GetDeveloperModeStatus",
		"/nimi.runtime.v1.RuntimeDevelopmentService/GetLocalDevelopmentRunAccess",
		"/nimi.runtime.v1.RuntimeDevelopmentService/SetDeveloperMode",
		"/nimi.runtime.v1.RuntimeDevelopmentService/RegisterLocalDevelopmentProject",
		"/nimi.runtime.v1.RuntimeDevelopmentService/ListLocalDevelopmentRegistrations",
		"/nimi.runtime.v1.RuntimeDevelopmentService/RemoveLocalDevelopmentRegistration",
		"/nimi.runtime.v1.RuntimeDevelopmentService/EndLocalDevelopmentRun",
		"/nimi.runtime.v1.RuntimeDevelopmentService/ConnectLocalDevelopmentWebPeer",
		"/nimi.runtime.v1.RuntimeDevelopmentService/DisconnectLocalDevelopmentWebPeers":
		return protectedlocal.RoleLocalAppControl, true
	default:
		return "", false
	}
}

func protectedDesktopProductProfileMethod(method string) bool {
	if _, ok := protectedlocal.FirstPartyProfileMethod(protectedlocal.DesktopMachineProductProfileID, method); ok {
		return true
	}
	_, ok := protectedlocal.FirstPartyProfileMethod(protectedlocal.DesktopAccountProductProfileID, method)
	return ok
}

type protectedFirstPartyProfile struct {
	profileID string
	role      protectedlocal.OriginRole
	kind      protectedlocal.FirstPartyMethodKind
	account   bool
}

// protectedDesktopNetConn is minted only after the native listener has
// completed OS peer verification and established a protected-local Connection.
// The private concrete type prevents an ordinary listener from supplying the
// capability to the gRPC handshake.
type protectedDesktopNetConn struct {
	net.Conn
	desktopConnection *protectedlocal.Connection
	closeOnce         sync.Once
	closeErr          error
}

func wrapProtectedDesktopNetConn(raw net.Conn, connection *protectedlocal.Connection) net.Conn {
	return &protectedDesktopNetConn{Conn: raw, desktopConnection: connection}
}

// nativeVerifiedDesktopListener accepts only the opaque connection carrier
// minted by protectedlocal after Windows peer verification. The capability is
// extracted through a package-private carrier method, so an ordinary listener
// cannot promote a raw net.Conn into protected gRPC transport authority.
type nativeVerifiedDesktopListener struct {
	net.Listener
}

func (listener *nativeVerifiedDesktopListener) Accept() (net.Conn, error) {
	if listener == nil || listener.Listener == nil {
		return nil, fmt.Errorf("verified native Desktop listener is required")
	}
	raw, err := listener.Listener.Accept()
	if err != nil {
		return nil, err
	}
	connection, ok := protectedlocal.NativeDesktopConnectionFromNetConn(raw)
	if !ok {
		_ = raw.Close()
		return nil, fmt.Errorf("native Desktop listener returned an unverified connection")
	}
	return wrapProtectedDesktopNetConn(raw, connection), nil
}

func (connection *protectedDesktopNetConn) Close() error {
	if connection == nil {
		return nil
	}
	connection.closeOnce.Do(func() {
		var transportErr error
		if connection.Conn != nil {
			transportErr = connection.Conn.Close()
		}
		if connection.desktopConnection != nil {
			connection.desktopConnection.Revoke()
		}
		connection.closeErr = transportErr
	})
	return connection.closeErr
}

type protectedDesktopAuthInfo struct {
	connection *protectedlocal.Connection
}

func (*protectedDesktopAuthInfo) AuthType() string { return "nimi-protected-local-v1" }

type protectedDesktopTransportCredentials struct {
	refusals *transportRefusalAudit
}

func newProtectedDesktopTransportCredentials(refusals *transportRefusalAudit) credentials.TransportCredentials {
	return protectedDesktopTransportCredentials{refusals: refusals}
}

func (protectedDesktopTransportCredentials) ClientHandshake(context.Context, string, net.Conn) (net.Conn, credentials.AuthInfo, error) {
	return nil, nil, fmt.Errorf("protected Desktop transport credentials are server-only")
}

func (creds protectedDesktopTransportCredentials) ServerHandshake(raw net.Conn) (net.Conn, credentials.AuthInfo, error) {
	connection, ok := raw.(*protectedDesktopNetConn)
	if !ok || connection == nil || connection.Conn == nil || connection.desktopConnection == nil {
		creds.refusals.recordHandshake(runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED)
		return nil, nil, fmt.Errorf("protected Desktop transport requires a native verified connection")
	}
	if !connection.desktopConnection.VerifiedDesktopTransport() && !connection.desktopConnection.InstalledSupervisorTransport() {
		creds.refusals.recordHandshake(runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		return nil, nil, fmt.Errorf("protected Desktop transport requires the verified Desktop role")
	}
	return raw, &protectedDesktopAuthInfo{connection: connection.desktopConnection}, nil
}

func (protectedDesktopTransportCredentials) Info() credentials.ProtocolInfo {
	return credentials.ProtocolInfo{
		SecurityProtocol: "nimi-protected-local",
		SecurityVersion:  "1",
	}
}

func (creds protectedDesktopTransportCredentials) Clone() credentials.TransportCredentials {
	return protectedDesktopTransportCredentials{refusals: creds.refusals}
}

func (protectedDesktopTransportCredentials) OverrideServerName(string) error {
	return fmt.Errorf("protected Desktop transport has no portable server name")
}

type protectedAccountPrincipalProvider interface {
	BindAuthenticatedRuntimeGeneration(context.Context) (*runtimev1.AccountProjection, uint64, <-chan struct{}, bool)
}

func newProtectedDesktopRPCServer(
	runtimeControlService runtimev1.RuntimeServiceControlServiceServer,
	authService runtimev1.RuntimeAuthServiceServer,
	accountService runtimev1.RuntimeAccountServiceServer,
	realmRealtimeService runtimev1.RuntimeRealmRealtimeServiceServer,
	auditService runtimev1.RuntimeAuditServiceServer,
	localService runtimev1.RuntimeLocalServiceServer,
	aiService runtimev1.RuntimeAiServiceServer,
	agentService runtimev1.RuntimeAgentServiceServer,
	connectorService runtimev1.RuntimeConnectorServiceServer,
	externalAgentService runtimev1.RuntimeExternalAgentServiceServer,
	appService runtimev1.RuntimeAppServiceServer,
	developmentService runtimev1.RuntimeDevelopmentServiceServer,
	artifactService runtimev1.RuntimeArtifactServiceServer,
	desktopSessions *protectedlocal.DesktopSessionManager,
	accountPrincipalProvider protectedAccountPrincipalProvider,
	appOwnerAdmission protectedAppOwnerAdmission,
	formalAppAdmission protectedFormalAppAdmission,
	rpcRegistry *activeRPCRegistry,
	refusals *transportRefusalAudit,
) *grpc.Server {
	// Refusals decided by this chain are recorded; admitted calls are recorded
	// only by their owners.
	transportUnary := refusals.unary(newUnaryProtectedDesktopTransportInterceptor(desktopSessions, accountPrincipalProvider, appOwnerAdmission, formalAppAdmission))
	transportStream := refusals.stream(newStreamProtectedDesktopTransportInterceptor(desktopSessions, accountPrincipalProvider, formalAppAdmission))
	server := grpc.NewServer(
		grpc.Creds(newProtectedDesktopTransportCredentials(refusals)),
		grpc.KeepaliveEnforcementPolicy(protectedGRPCKeepalivePolicy()),
		grpc.MaxRecvMsgSize(maxGRPCRecvMessageBytes),
		grpc.MaxSendMsgSize(maxGRPCSendMessageBytes),
		grpc.MaxConcurrentStreams(maxGRPCConcurrentStreams),
		grpc.ReadBufferSize(grpcIOBufferBytes),
		grpc.WriteBufferSize(grpcIOBufferBytes),
		grpc.ChainUnaryInterceptor(newUnaryActivityInterceptor(rpcRegistry), transportUnary),
		grpc.ChainStreamInterceptor(newStreamActivityInterceptor(rpcRegistry), transportStream),
	)
	runtimev1.RegisterRuntimeServiceControlServiceServer(server, runtimeControlService)
	runtimev1.RegisterRuntimeAuthServiceServer(server, authService)
	runtimev1.RegisterRuntimeAccountServiceServer(server, accountService)
	runtimev1.RegisterRuntimeRealmRealtimeServiceServer(server, realmRealtimeService)
	runtimev1.RegisterRuntimeAuditServiceServer(server, auditService)
	runtimev1.RegisterRuntimeLocalServiceServer(server, localService)
	runtimev1.RegisterRuntimeAiServiceServer(server, aiService)
	if realtimeService, ok := aiService.(runtimev1.RuntimeAiRealtimeServiceServer); ok {
		runtimev1.RegisterRuntimeAiRealtimeServiceServer(server, realtimeService)
	}
	if videoService, ok := aiService.(runtimev1.RuntimeAiVideoSessionServiceServer); ok {
		runtimev1.RegisterRuntimeAiVideoSessionServiceServer(server, videoService)
	}
	runtimev1.RegisterRuntimeAgentServiceServer(server, agentService)
	runtimev1.RegisterRuntimeConnectorServiceServer(server, connectorService)
	runtimev1.RegisterRuntimeExternalAgentServiceServer(server, externalAgentService)
	runtimev1.RegisterRuntimeAppServiceServer(server, appService)
	runtimev1.RegisterRuntimeDevelopmentServiceServer(server, developmentService)
	runtimev1.RegisterRuntimeArtifactServiceServer(server, artifactService)
	return server
}

func newUnaryProtectedDesktopTransportInterceptor(desktopSessions *protectedlocal.DesktopSessionManager, accountPrincipalProvider protectedAccountPrincipalProvider, appOwnerAdmission protectedAppOwnerAdmission, formalAppAdmission ...protectedFormalAppAdmission) grpc.UnaryServerInterceptor {
	var formalAdmission protectedFormalAppAdmission
	if len(formalAppAdmission) == 1 {
		formalAdmission = formalAppAdmission[0]
	}
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if info == nil {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		if p, ok := peer.FromContext(ctx); ok {
			if auth, ok := p.AuthInfo.(*protectedDesktopAuthInfo); ok && auth != nil && auth.connection.InstalledSupervisorTransport() {
				if !installedSupervisorMethod(info.FullMethod) {
					return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
				}
				if err := protectedlocal.RevalidateDesktopConnectionProcess(ctx, auth.connection); err != nil {
					return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH)
				}
				return handler(protectedlocal.ContextWithDesktopConnection(ctx, auth.connection), req)
			}
		}
		bundledProfile, bundled, bundledErr := resolveProtectedBundledAppProfile(ctx, info.FullMethod, protectedlocal.FirstPartyMethodUnary)
		if bundledErr != nil {
			return nil, bundledErr
		}
		firstPartyProfile, firstParty, firstPartyErr := resolveProtectedFirstPartyProfile(ctx, info.FullMethod, protectedlocal.FirstPartyMethodUnary)
		if firstPartyErr != nil || (bundled && firstParty) {
			if firstPartyErr != nil {
				return nil, firstPartyErr
			}
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		if !bundled && !firstParty && protectedDesktopProductProfileMethod(info.FullMethod) {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		if !bundled && !firstParty && !protectedDesktopUnaryMethodAllowed(info.FullMethod) {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		connection, err := protectedDesktopConnectionFromPeer(ctx)
		if err != nil {
			return nil, err
		}
		protectedContext := protectedlocal.ContextWithDesktopConnection(ctx, connection)
		if err := authorizeProtectedDesktopMethodForProfile(protectedContext, info.FullMethod, desktopSessions, bundled, firstPartyProfile, firstParty); err != nil {
			return nil, err
		}
		protectedContext, err = withProtectedConnectionOwnerDecision(protectedContext)
		if err != nil {
			return nil, err
		}
		if bundled || firstPartyProfile.account {
			appID := envelope.ProtectedDesktopAppID
			bindingSlot := firstPartyProfile.profileID
			if bundled {
				appID = bundledProfile.AppID
				bindingSlot = bundledProfile.ProfileID
			}
			formalContext, authorized, formalErr := authorizeProtectedFormalAppOperation(
				protectedContext, info.FullMethod, req, appID, bindingSlot,
				desktopSessions, formalAdmission, false,
			)
			if formalErr != nil {
				return nil, formalErr
			}
			if authorized {
				if !strings.HasPrefix(info.FullMethod, "/nimi.runtime.v1.RuntimeAiVideoSessionService/") {
					return handler(formalContext, req)
				}
				// Video Sessions retain the same technical-session resource
				// binding on formal Apps as on ordinary protected Apps.
				formalConnection, ok := protectedlocal.LocalAppConnectionFromContext(formalContext)
				if !ok || formalConnection == nil {
					return nil, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
				}
				if err := authorizeProtectedLocalAppRealtimeResource(formalContext, formalConnection, info.FullMethod, req); err != nil {
					return nil, err
				}
				response, err := handler(formalContext, req)
				if err != nil {
					return nil, err
				}
				if err := updateProtectedLocalAppRealtimeResource(formalContext, formalConnection, info.FullMethod, req, response, info.Server); err != nil {
					return nil, err
				}
				return response, nil
			}
		}
		if formalAppSessionMethod(info.FullMethod) && (bundled || firstPartyProfile.account) {
			if formalAdmission == nil || desktopSessions == nil {
				return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
			}
			appID := envelope.ProtectedDesktopAppID
			bindingSlot := firstPartyProfile.profileID
			if bundled {
				appID = bundledProfile.AppID
				bindingSlot = bundledProfile.ProfileID
			}
			formalContext, release, bindErr := formalAdmission.BindFormalAppSession(
				protectedContext, appID, bindingSlot, desktopSessions.OperationSessionID(),
			)
			if bindErr != nil {
				return nil, bindErr
			}
			defer release()
			return handler(formalContext, req)
		}
		var cancel context.CancelFunc
		if bundled && bundledProfile.AppID != bundledavatar.AppID {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
		}
		if bundled {
			principal, err := bindBundledAvatarPrincipal(protectedContext, bundledProfile.Capability, desktopSessions, accountPrincipalProvider)
			if err != nil {
				return nil, err
			}
			protectedContext, cancel = context.WithCancel(protectedContext)
			protectedContext = bindProtectedPrincipalContext(protectedContext, principal, cancel)
			protectedContext = envelope.WithValidatedProtectedCapability(
				protectedContext,
				bundledavatar.AppID,
				bundledProfile.Capability,
			)
		} else if firstPartyProfile.account {
			principal, err := bindDesktopAccountProductPrincipal(protectedContext, firstPartyProfile.profileID, desktopSessions, accountPrincipalProvider)
			if err != nil {
				return nil, err
			}
			protectedContext, err = bindDesktopAccountHandlerIdentity(protectedContext, principal)
			if err != nil {
				return nil, err
			}
			protectedContext, cancel = context.WithCancel(protectedContext)
			protectedContext = bindProtectedPrincipalContext(protectedContext, principal, cancel)
			protectedContext = withDesktopAccountProductAuthorizationDecision(protectedContext, info.FullMethod)
			protectedContext, err = withAuthorizedAppOwnerDecision(protectedContext, info.FullMethod, req, appOwnerAdmission)
			if err != nil {
				return nil, err
			}
		} else {
			if firstParty && authn.IdentityFromContext(protectedContext) != nil {
				return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
			}
			protectedContext = withProtectedDesktopAuthorizationDecision(protectedContext, info.FullMethod)
		}
		if cancel != nil {
			defer cancel()
		}
		return handler(protectedContext, req)
	}
}

// An installed-App supervisor is never a first-party Home or account caller.
// Its native channel remains live across the lifetime of management windows.
func installedSupervisorMethod(method string) bool {
	switch method {
	case "/nimi.runtime.v1.RuntimeAppService/PrepareInstalledAppLaunch",
		"/nimi.runtime.v1.RuntimeAppService/BindLocalAppProcess",
		"/nimi.runtime.v1.RuntimeAppService/GetInstalledAppRunAccess",
		"/nimi.runtime.v1.RuntimeAppService/EndInstalledAppRun":
		return true
	default:
		return false
	}
}

func formalAppSessionMethod(method string) bool {
	return method == protectedOpenLocalAppSessionMethod || method == protectedRenewLocalAppSessionMethod || method == protectedRebindLocalAppSessionMethod || method == protectedWaitLocalAppSessionEndMethod
}

func withAuthorizedAppOwnerDecision(ctx context.Context, method string, request any, admission protectedAppOwnerAdmission) (context.Context, error) {
	var owner *runtimev1.AIConfigOwner
	switch method {
	case "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig":
		req, ok := request.(*runtimev1.GetAppAIConfigRequest)
		if !ok || req == nil {
			return ctx, nil
		}
		owner = req.GetOwner()
	case "/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig":
		req, ok := request.(*runtimev1.OverwriteAppAIConfigRequest)
		if !ok || req == nil || req.GetConfig() == nil {
			return ctx, nil
		}
		owner = req.GetConfig().GetOwner()
	case "/nimi.runtime.v1.RuntimeAiService/ListAppAIConfigOptions":
		req, ok := request.(*runtimev1.ListAppAIConfigOptionsRequest)
		if !ok || req == nil {
			return ctx, nil
		}
		owner = req.GetOwner()
	case "/nimi.runtime.v1.RuntimeAiService/SeedAppAIConfigFromAccountDefault":
		req, ok := request.(*runtimev1.SeedAppAIConfigFromAccountDefaultRequest)
		if !ok || req == nil {
			return ctx, nil
		}
		owner = req.GetOwner()
	case "/nimi.runtime.v1.RuntimeAiService/DeleteAppAIConfigSlot":
		req, ok := request.(*runtimev1.DeleteAppAIConfigSlotRequest)
		if !ok || req == nil {
			return ctx, nil
		}
		owner = req.GetOwner()
	default:
		return ctx, nil
	}
	if owner.GetAccountDefault() != nil {
		principal, ok := protectedprincipal.FromContext(ctx)
		if !ok || !principal.IsRuntimeOwnerManager() {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
		}
		return ctx, nil
	}
	appOwner, ok := owner.GetOwner().(*runtimev1.AIConfigOwner_App)
	if !ok || appOwner.App == nil {
		return ctx, nil
	}
	appID := appOwner.App.GetAppId()
	if appID == "" || strings.TrimSpace(appID) != appID {
		return ctx, nil
	}
	principal, ok := protectedprincipal.FromContext(ctx)
	if !ok || !principal.IsRuntimeOwnerManager() {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if appID == principal.AppID {
		return ctx, nil
	}
	if admission == nil || !admission(ctx, appID) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return protectedprincipal.ContextWithAuthorizedAppOwnerDecision(ctx, appID), nil
}

func withDesktopAccountProductAuthorizationDecision(ctx context.Context, method string) context.Context {
	switch method {
	case "/nimi.runtime.v1.RuntimeAppService/SendAppMessage":
		return envelope.WithValidatedProtectedCapability(ctx, envelope.ProtectedDesktopAppID, "runtime.agent.turn.write")
	case "/nimi.runtime.v1.RuntimeAppService/SubscribeAppMessages":
		return envelope.WithValidatedProtectedCapability(ctx, envelope.ProtectedDesktopAppID, "runtime.agent.turn.read")
	default:
		return ctx
	}
}

func withProtectedDesktopAuthorizationDecision(ctx context.Context, method string) context.Context {
	if method != protectedDesktopAuditProjectionMethod {
		return ctx
	}
	return envelope.WithValidatedProtectedCapability(
		ctx,
		envelope.ProtectedDesktopAppID,
		envelope.ProtectedDesktopAuditReadCapability,
	)
}

func withProtectedConnectionOwnerDecision(ctx context.Context) (context.Context, error) {
	connectionID, ok := protectedlocal.VerifiedDesktopConnectionIDFromContext(ctx)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	return rpcctx.WithProtectedConnectionOwnerToken(ctx, rpcctx.ProtectedConnectionOwnerToken(connectionID)), nil
}

type protectedDesktopServerStream struct {
	grpc.ServerStream
	ctx       context.Context
	principal *protectedprincipal.Principal
}

func (stream *protectedDesktopServerStream) Context() context.Context {
	return stream.ctx
}

func (stream *protectedDesktopServerStream) SendMsg(message any) error {
	if stream.principal != nil && !stream.principal.Valid() {
		return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return stream.ServerStream.SendMsg(message)
}

func (stream *protectedDesktopServerStream) RecvMsg(message any) error {
	if stream.principal != nil && !stream.principal.Valid() {
		return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return stream.ServerStream.RecvMsg(message)
}

func newStreamProtectedDesktopTransportInterceptor(desktopSessions *protectedlocal.DesktopSessionManager, accountPrincipalProvider protectedAccountPrincipalProvider, formalAppAdmission ...protectedFormalAppAdmission) grpc.StreamServerInterceptor {
	var formalAdmission protectedFormalAppAdmission
	if len(formalAppAdmission) == 1 {
		formalAdmission = formalAppAdmission[0]
	}
	return func(srv any, stream grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		if info == nil {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		bundledProfile, bundled, bundledErr := resolveProtectedBundledAppProfile(stream.Context(), info.FullMethod, protectedlocal.FirstPartyMethodServerStream)
		if bundledErr != nil {
			return bundledErr
		}
		firstPartyProfile, firstParty, firstPartyErr := resolveProtectedFirstPartyProfile(stream.Context(), info.FullMethod, protectedlocal.FirstPartyMethodServerStream)
		if firstPartyErr != nil || (bundled && firstParty) {
			if firstPartyErr != nil {
				return firstPartyErr
			}
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		if !bundled && !firstParty && protectedDesktopProductProfileMethod(info.FullMethod) {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		if !bundled && !firstParty && !protectedDesktopStreamMethodAllowed(info.FullMethod) {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		connection, err := protectedDesktopConnectionFromPeer(stream.Context())
		if err != nil {
			return err
		}
		protectedContext := protectedlocal.ContextWithDesktopConnection(stream.Context(), connection)
		if err := authorizeProtectedDesktopMethodForProfile(protectedContext, info.FullMethod, desktopSessions, bundled, firstPartyProfile, firstParty); err != nil {
			return err
		}
		protectedContext, err = withProtectedConnectionOwnerDecision(protectedContext)
		if err != nil {
			return err
		}
		if bundled || firstPartyProfile.account {
			appID := envelope.ProtectedDesktopAppID
			bindingSlot := firstPartyProfile.profileID
			if bundled {
				appID = bundledProfile.AppID
				bindingSlot = bundledProfile.ProfileID
			}
			formalContext, authorized, formalErr := authorizeProtectedFormalAppOperation(
				protectedContext, info.FullMethod, nil, appID, bindingSlot,
				desktopSessions, formalAdmission, true,
			)
			if formalErr != nil {
				return formalErr
			}
			if authorized {
				return handler(srv, &protectedDesktopServerStream{ServerStream: stream, ctx: formalContext})
			}
		}
		var principal *protectedprincipal.Principal
		var cancel context.CancelFunc
		if bundled && bundledProfile.AppID != bundledavatar.AppID {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
		}
		if bundled {
			bound, err := bindBundledAvatarPrincipal(protectedContext, bundledProfile.Capability, desktopSessions, accountPrincipalProvider)
			if err != nil {
				return err
			}
			protectedContext, cancel = context.WithCancel(protectedContext)
			protectedContext = bindProtectedPrincipalContext(protectedContext, bound, cancel)
			protectedContext = envelope.WithValidatedProtectedCapability(
				protectedContext,
				bundledavatar.AppID,
				bundledProfile.Capability,
			)
			principal = &bound
		} else if firstPartyProfile.account || info.FullMethod == protectedUploadArtifactMethod {
			profileID := firstPartyProfile.profileID
			if info.FullMethod == protectedUploadArtifactMethod {
				profileID = protectedlocal.DesktopAccountProductProfileID
			}
			bound, err := bindDesktopAccountProductPrincipal(protectedContext, profileID, desktopSessions, accountPrincipalProvider)
			if err != nil {
				return err
			}
			protectedContext, err = bindDesktopAccountHandlerIdentity(protectedContext, bound)
			if err != nil {
				return err
			}
			protectedContext, cancel = context.WithCancel(protectedContext)
			protectedContext = bindProtectedPrincipalContext(protectedContext, bound, cancel)
			protectedContext = withDesktopAccountProductAuthorizationDecision(protectedContext, info.FullMethod)
			principal = &bound
		} else if firstParty && authn.IdentityFromContext(protectedContext) != nil {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
		}
		if cancel != nil {
			defer cancel()
		}
		return handler(srv, &protectedDesktopServerStream{ServerStream: stream, ctx: protectedContext, principal: principal})
	}
}

func bindProtectedPrincipalContext(ctx context.Context, principal protectedprincipal.Principal, cancel context.CancelFunc) context.Context {
	go func() {
		select {
		case <-principal.Done():
			cancel()
		case <-ctx.Done():
		}
	}()
	return protectedprincipal.With(ctx, principal)
}

func bindBundledAvatarPrincipal(
	ctx context.Context,
	capability string,
	desktopSessions *protectedlocal.DesktopSessionManager,
	provider protectedAccountPrincipalProvider,
) (protectedprincipal.Principal, error) {
	if desktopSessions == nil || provider == nil {
		return protectedprincipal.Principal{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE)
	}
	projection, generation, invalidated, ok := provider.BindAuthenticatedRuntimeGeneration(ctx)
	connection, connected := protectedlocal.DesktopConnectionFromContext(ctx)
	var principal protectedprincipal.Principal
	if _, direct := connection.DirectDesktopPeer(); connected && direct {
		principal = protectedprincipal.NewDirect(
			bundledavatar.AppID, bundledavatar.ProfileID, capability, projection,
			generation, invalidated, connection.Done(),
		)
	} else {
		principal = protectedprincipal.New(
			bundledavatar.AppID, bundledavatar.ProfileID, capability, projection,
			generation, desktopSessions.BootEpoch(), invalidated,
		)
	}
	principal.BootEpoch = desktopSessions.OperationSessionID()
	if !ok || !principal.Valid() {
		return protectedprincipal.Principal{}, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return principal, nil
}

func bindDesktopAccountProductPrincipal(
	ctx context.Context,
	profileID string,
	desktopSessions *protectedlocal.DesktopSessionManager,
	provider protectedAccountPrincipalProvider,
) (protectedprincipal.Principal, error) {
	if desktopSessions == nil || provider == nil || profileID != protectedlocal.DesktopAccountProductProfileID {
		return protectedprincipal.Principal{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE)
	}
	projection, generation, invalidated, ok := provider.BindAuthenticatedRuntimeGeneration(ctx)
	connection, connected := protectedlocal.DesktopConnectionFromContext(ctx)
	var principal protectedprincipal.Principal
	if _, direct := connection.DirectDesktopPeer(); connected && direct {
		principal = protectedprincipal.NewDirectDesktopAccountProduct(
			projection, generation, invalidated, connection.Done(),
		)
		principal.BootEpoch = desktopSessions.OperationSessionID()
	} else {
		principal = protectedprincipal.NewDesktopAccountProduct(
			projection, generation, desktopSessions.OperationSessionID(), invalidated,
		)
	}
	if !ok || !principal.Valid() {
		return protectedprincipal.Principal{}, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return principal, nil
}

func authorizeProtectedFormalAppOperation(
	ctx context.Context,
	method string,
	request any,
	appID string,
	bindingSlot string,
	desktopSessions *protectedlocal.DesktopSessionManager,
	admission protectedFormalAppAdmission,
	stream bool,
) (context.Context, bool, error) {
	ingress := protectedLocalAppUnaryIngress(method, request)
	if stream {
		ingress = protectedLocalAppStreamIngress(method)
	}
	classification, err := localappop.ClassifyIngress(ingress)
	if err != nil {
		return ctx, false, nil
	}
	if appID == envelope.ProtectedDesktopAppID {
		switch classification.Operation {
		case localappop.OperationAppAIConfigGet,
			localappop.OperationAppAIConfigOverwrite,
			localappop.OperationAppAIConfigOptionsList,
			localappop.OperationAppAIConfigSeedFromAccountDefault,
			localappop.OperationAppAIConfigSlotDelete:
			// A non-self or account_default assertion is the Desktop projected-owner manager path.
			// Owner-free self requests remain ordinary formal App operations.
			if desktopManagedAppAIConfigAssertion(request, appID) {
				return ctx, false, nil
			}
		}
	}
	if desktopSessions == nil || admission == nil {
		return ctx, false, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	authorized, err := admission.AuthorizeFormalAppIngress(ctx, appID, bindingSlot, desktopSessions.OperationSessionID(), ingress)
	if err != nil {
		return ctx, false, err
	}
	return authorized, true, nil
}

func desktopManagedAppAIConfigAssertion(request any, selfAppID string) bool {
	var owner *runtimev1.AIConfigOwner
	switch typed := request.(type) {
	case *runtimev1.GetAppAIConfigRequest:
		owner = typed.GetOwner()
	case *runtimev1.OverwriteAppAIConfigRequest:
		if typed.GetConfig() != nil {
			owner = typed.GetConfig().GetOwner()
		}
	case *runtimev1.ListAppAIConfigOptionsRequest:
		owner = typed.GetOwner()
	case *runtimev1.SeedAppAIConfigFromAccountDefaultRequest:
		owner = typed.GetOwner()
	case *runtimev1.DeleteAppAIConfigSlotRequest:
		owner = typed.GetOwner()
	}
	if owner.GetAccountDefault() != nil {
		return true
	}
	appOwner, ok := owner.GetOwner().(*runtimev1.AIConfigOwner_App)
	if !ok || appOwner.App == nil {
		return false
	}
	appID := appOwner.App.GetAppId()
	return appID != "" && strings.TrimSpace(appID) == appID && appID != selfAppID
}

func bindDesktopAccountHandlerIdentity(ctx context.Context, principal protectedprincipal.Principal) (context.Context, error) {
	if !principal.Valid() {
		return nil, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if existing := authn.IdentityFromContext(ctx); existing != nil && strings.TrimSpace(existing.SubjectUserID) != principal.AccountID {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	return authn.WithIdentity(ctx, &authn.Identity{SubjectUserID: principal.AccountID}), nil
}

func resolveProtectedFirstPartyProfile(ctx context.Context, method string, expectedKind protectedlocal.FirstPartyMethodKind) (protectedFirstPartyProfile, bool, error) {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok || len(md.Get(protectedFirstPartyProfileMetadata)) == 0 {
		return protectedFirstPartyProfile{}, false, nil
	}
	markers := md.Get(protectedFirstPartyProfileMetadata)
	appIDs := md.Get("x-nimi-app-id")
	if len(markers) != 1 || len(appIDs) != 1 || appIDs[0] != envelope.ProtectedDesktopAppID {
		return protectedFirstPartyProfile{}, false, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	profile := protectedFirstPartyProfile{kind: expectedKind}
	switch markers[0] {
	case protectedlocal.DesktopMachineProductNativeMarker:
		profile.profileID = protectedlocal.DesktopMachineProductProfileID
		profile.role = protectedlocal.RoleVerifiedDesktopProcess
	case protectedlocal.DesktopAccountProductNativeMarker:
		profile.profileID = protectedlocal.DesktopAccountProductProfileID
		profile.role = protectedlocal.RoleDesktopAccountHost
		profile.account = true
	default:
		return protectedFirstPartyProfile{}, false, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	kind, admitted := protectedlocal.FirstPartyProfileMethod(profile.profileID, method)
	if !admitted || kind != expectedKind {
		return protectedFirstPartyProfile{}, false, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	return profile, true, nil
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-appacc-001
// The profile selects transport mechanics; formal registration owns App Access.
func resolveProtectedBundledAppProfile(ctx context.Context, method string, expectedKind protectedlocal.FirstPartyMethodKind) (protectedlocal.BundledAppMethodProfile, bool, error) {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok || len(md.Get(protectedBundledProfileMetadata)) == 0 {
		return protectedlocal.BundledAppMethodProfile{}, false, nil
	}
	profiles := md.Get(protectedBundledProfileMetadata)
	appIDs := md.Get("x-nimi-app-id")
	if len(profiles) != 1 || len(appIDs) != 1 {
		return protectedlocal.BundledAppMethodProfile{}, false, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	profile, admitted := protectedlocal.BundledAppMethod(appIDs[0], profiles[0], method)
	if !admitted || profile.Kind != expectedKind {
		return protectedlocal.BundledAppMethodProfile{}, false, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	return profile, true, nil
}

func authorizeProtectedDesktopMethodForProfile(
	ctx context.Context,
	method string,
	desktopSessions *protectedlocal.DesktopSessionManager,
	bundledAvatar bool,
	firstParty protectedFirstPartyProfile,
	hasFirstParty bool,
) error {
	if bundledAvatar {
		if desktopSessions == nil {
			return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE)
		}
		if err := desktopSessions.AuthorizeContext(ctx, protectedlocal.RoleBundledAppHost); err != nil {
			return protectedDesktopSessionAuthorizationError(err)
		}
		return nil
	}
	if hasFirstParty {
		if desktopSessions == nil {
			return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE)
		}
		if err := desktopSessions.AuthorizeContext(ctx, firstParty.role); err != nil {
			return protectedDesktopSessionAuthorizationError(err)
		}
		return nil
	}
	return authorizeProtectedDesktopMethod(ctx, method, desktopSessions)
}

func authorizeProtectedDesktopMethod(ctx context.Context, method string, desktopSessions *protectedlocal.DesktopSessionManager) error {
	role, allowed := protectedDesktopMethodRole(method)
	if !allowed {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	if method == protectedOpenDesktopSessionMethod {
		return nil
	}
	if desktopSessions == nil {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE)
	}
	if err := desktopSessions.AuthorizeContext(ctx, role); err != nil {
		return protectedDesktopSessionAuthorizationError(err)
	}
	return nil
}

func protectedDesktopSessionAuthorizationError(err error) error {
	var failure *protectedlocal.Failure
	if !errors.As(err, &failure) {
		return grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE,
			err,
			grpcerr.ReasonOptions{Message: "protected desktop session authorization failed"},
		)
	}
	reasonValue, ok := runtimev1.ReasonCode_value[string(failure.Reason())]
	if !ok {
		return grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE,
			err,
			grpcerr.ReasonOptions{Message: "protected desktop session authorization failed"},
		)
	}
	retryable := failure.Retryable()
	return grpcerr.WrapWithReasonCode(protectedDesktopSessionAuthorizationCode(failure.Reason()), runtimev1.ReasonCode(reasonValue), err, grpcerr.ReasonOptions{
		ActionHint: failure.ActionHint(),
		Retryable:  &retryable,
		Message:    "protected desktop session authorization failed",
	})
}

func protectedDesktopSessionAuthorizationCode(reason protectedlocal.Reason) codes.Code {
	switch reason {
	case protectedlocal.ReasonDesktopControlTransportRequired,
		protectedlocal.ReasonDesktopExecutableTrustFailed,
		protectedlocal.ReasonProtectedOriginRoleMismatch,
		protectedlocal.ReasonProtectedLocalRuntimePrincipalRequired:
		return codes.PermissionDenied
	case protectedlocal.ReasonDesktopProcessVerificationUnavailable:
		return codes.Unauthenticated
	case protectedlocal.ReasonProtectedLocalBootEpochMismatch:
		return codes.FailedPrecondition
	case protectedlocal.ReasonProtectedLocalLedgerRollbackDetected:
		return codes.DataLoss
	default:
		return codes.Unavailable
	}
}

func protectedDesktopConnectionFromPeer(ctx context.Context) (*protectedlocal.Connection, error) {
	peerInfo, ok := peer.FromContext(ctx)
	if !ok || peerInfo == nil {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED)
	}
	authInfo, ok := peerInfo.AuthInfo.(*protectedDesktopAuthInfo)
	if !ok || authInfo == nil || authInfo.connection == nil {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED)
	}
	if !authInfo.connection.VerifiedDesktopTransport() {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	return authInfo.connection, nil
}

var _ credentials.AuthInfo = (*protectedDesktopAuthInfo)(nil)
var _ credentials.TransportCredentials = protectedDesktopTransportCredentials{}
