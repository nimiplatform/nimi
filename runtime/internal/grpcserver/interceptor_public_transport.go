package grpcserver

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
)

var publicTransportBlockedMethods = map[string]runtimev1.ReasonCode{
	"/nimi.runtime.v1.RuntimeDevelopmentService/GetLocalDevelopmentRunAccess":     runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkReferences":        runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/StartLocalAppAgentWork":                 runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWork":                   runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWorkStatus":             runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkToolCalls":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/SubmitLocalAppAgentWorkToolResult":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/CancelLocalAppAgentWork":                runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentWorkEvents":       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationCatalog":           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationConnections":       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/InvokeIntegrationCall":            runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	protectedIntegrationSnapshotsMethod:                                           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationCall":               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationCalls":             runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/CancelIntegrationCall":            runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/RegisterIntegrationProvider":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/UnregisterIntegrationProvider":    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/PollIntegrationProvider":          runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/CompleteIntegrationProvider":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationManagement":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/PutIntegrationConnection":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/RemoveIntegrationConnection":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/SetIntegrationPermission":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/StartIntegrationConnectionSetup":  runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationConnectionSetup":    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/SubmitIntegrationConnectionSetup": runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeIntegrationService/CancelIntegrationConnectionSetup": runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,

	"/nimi.runtime.v1.RuntimeAppActivityService/PutAppActivity":                      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/ListAppActivities":                   runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityChanges":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/MarkAppActivityRead":                 runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/OpenAppActivity":                     runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityOpenRequests":    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/CompleteAppActivityOpenRequest":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppActivityService/ResolveAppActivityOpenLaunch":        runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/ResolveDesktopAgentReference":              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/CompleteAppPackageUninstall":                 runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAppService/PrepareInstalledAppLaunch":                   runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAppService/EndInstalledAppRun":                          runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAppService/GetInstalledAppRunAccess":                    runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeStop":               runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeRestart":            runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeServiceControlService/GetRuntimeServiceState":           runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAuthService/OpenDesktopSession":                         runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAuthService/OpenLocalAppSession":                        runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAuthService/RenewLocalAppSession":                       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession":                      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAuthService/WaitLocalAppSessionEnd":                     runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/PrepareLocalAppLaunch":                       runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAppService/BindLocalAppProcess":                         runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAppService/RebindLocalAppProcess":                       runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
	"/nimi.runtime.v1.RuntimeAppService/SendAppMessage":                              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/SubscribeAppMessages":                        runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/ReadLocalAppStorageJson":                     runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/WriteLocalAppStorageJson":                    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/RemoveLocalAppStorageJson":                   runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/StatLocalAppAsset":                           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/RevealLocalAppAsset":                         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/ListLocalAppAssets":                          runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/WriteLocalAppAsset":                          runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/ReadLocalAppAsset":                           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/RemoveLocalAppAsset":                         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/MoveLocalAppAsset":                           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAppService/AdoptLocalAppArtifact":                       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentIntroduction":              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentReferences":               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetPersonalAgentReadiness":                 runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/SetPersonalAgentPin":                       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/RequestLocalAppDisplay":                    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/ReceiveLocalAppDisplay":                    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppConversation":                  runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/SendLocalAppConversationTurn":              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/UploadLocalAppConversationAttachment":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/ReadLocalAppConversationArtifact":          runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/TranscribeLocalAppConversationVoice":       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/RenderLocalAppConversationVoice":           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/InterruptLocalAppConversationTurn":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppConversationEvents":       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppConversationSnapshot":           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppSharedLocalAgentAIConfig":       runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/OverwriteLocalAppSharedLocalAgentAIConfig": runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentManagerSnapshot":           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentLifeSpaceSnapshot":         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentLifeSpaceSettings":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentAutonomySnapshot":          runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentAutonomy":               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/CancelLocalAppConversationFollowUp":        runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentConversationContext":    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentPresentationSnapshot":      runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/CommitLocalAppAgentPresentation":           runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/InspectLocalAppAgentMemory":                runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/CorrectLocalAppAgentMemory":                runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/ForgetLocalAppAgentMemory":                 runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/SetLocalAppAgentMemoryEnabled":             runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/DeleteAllLocalAppAgentMemory":              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/OpenConversationAnchor":                    runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAgentService/GetPublicChatSessionSnapshot":              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/ListDesktopConnectorReferences":               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAuditService/ListDesktopAICloudHistory":                 runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig":                               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig":                         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/SeedAppAIConfigFromAccountDefault":            runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/DeleteAppAIConfigSlot":                        runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/ExecuteScenario":                              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/StreamScenario":                               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/SubmitScenarioJob":                            runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/GetScenarioJob":                               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/CancelScenarioJob":                            runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/SubscribeScenarioJobEvents":                   runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/GetScenarioArtifacts":                         runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/GetVoiceAsset":                                runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/ListVoiceAssets":                              runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/DeleteVoiceAsset":                             runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
	"/nimi.runtime.v1.RuntimeAiService/UploadArtifact":                               runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
}

func newUnaryPublicTransportInterceptor() grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if reason, blocked := publicTransportDenial(info.FullMethod); blocked {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, reason)
		}
		return handler(ctx, req)
	}
}

func newStreamPublicTransportInterceptor() grpc.StreamServerInterceptor {
	return func(srv any, ss grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		if reason, blocked := publicTransportDenial(info.FullMethod); blocked {
			return grpcerr.WithReasonCode(codes.PermissionDenied, reason)
		}
		return handler(srv, ss)
	}
}

func publicTransportDenial(fullMethod string) (runtimev1.ReasonCode, bool) {
	if formalAppSessionMethod(fullMethod) {
		return publicTransportBlockedMethods[fullMethod], true
	}
	if protectedlocal.IsFirstPartyProtectedProfileMethod(fullMethod) {
		return runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED, true
	}
	if reason, blocked := publicTransportBlockedMethods[fullMethod]; blocked {
		return reason, true
	}
	if strings.HasPrefix(fullMethod, "/nimi.runtime.v1.RuntimeAccountService/") {
		return runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED, true
	}
	if strings.HasPrefix(fullMethod, "/nimi.runtime.v1.RuntimeDevelopmentService/") ||
		strings.HasPrefix(fullMethod, "/nimi.runtime.v1.RuntimeRemoteAccessService/") {
		return runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED, true
	}
	if strings.HasPrefix(fullMethod, "/nimi.runtime.v1.RuntimeAiRealtimeService/") ||
		strings.HasPrefix(fullMethod, "/nimi.runtime.v1.RuntimeAiVisualSessionService/") ||
		strings.HasPrefix(fullMethod, "/nimi.runtime.v1.RuntimeArtifactService/") {
		return runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH, true
	}
	return runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, false
}
