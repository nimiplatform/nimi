package grpcserver

import (
	"context"
	"fmt"
	"net"
	"strings"
	"sync"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

const (
	protectedPersonaMediaStoreMethod                = "/nimi.runtime.v1.RuntimeAppService/StoreLocalAppPersonaMedia"
	protectedPersonaMediaInspectMethod              = "/nimi.runtime.v1.RuntimeAppService/InspectLocalAppPersonaMedia"
	protectedPersonaMediaAccessMethod               = "/nimi.runtime.v1.RuntimeAppService/SetLocalAppPersonaMediaAccess"
	protectedPersonaReadinessMethod                 = "/nimi.runtime.v1.RuntimeAppService/GetLocalAppPersonaReadiness"
	protectedAgentWorkReferenceListMethod           = "/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkReferences"
	protectedAgentWorkStartMethod                   = "/nimi.runtime.v1.RuntimeAgentService/StartLocalAppAgentWork"
	protectedAgentWorkGetMethod                     = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWork"
	protectedAgentWorkStatusGetMethod               = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWorkStatus"
	protectedAgentWorkToolCallsListMethod           = "/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkToolCalls"
	protectedAgentWorkToolResultSubmitMethod        = "/nimi.runtime.v1.RuntimeAgentService/SubmitLocalAppAgentWorkToolResult"
	protectedAgentWorkCancelMethod                  = "/nimi.runtime.v1.RuntimeAgentService/CancelLocalAppAgentWork"
	protectedAgentWorkEventsSubscribeMethod         = "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentWorkEvents"
	protectedIntegrationCatalogListMethod           = "/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationCatalog"
	protectedIntegrationConnectionListMethod        = "/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationConnections"
	protectedIntegrationCallInvokeMethod            = "/nimi.runtime.v1.RuntimeIntegrationService/InvokeIntegrationCall"
	protectedIntegrationSnapshotsMethod             = "/nimi.runtime.v1.RuntimeIntegrationService/SubscribeIntegrationSnapshots"
	protectedIntegrationCallGetMethod               = "/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationCall"
	protectedIntegrationCallListMethod              = "/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationCalls"
	protectedIntegrationCallCancelMethod            = "/nimi.runtime.v1.RuntimeIntegrationService/CancelIntegrationCall"
	protectedIntegrationProviderRegisterMethod      = "/nimi.runtime.v1.RuntimeIntegrationService/RegisterIntegrationProvider"
	protectedIntegrationProviderUnregisterMethod    = "/nimi.runtime.v1.RuntimeIntegrationService/UnregisterIntegrationProvider"
	protectedIntegrationProviderPollMethod          = "/nimi.runtime.v1.RuntimeIntegrationService/PollIntegrationProvider"
	protectedIntegrationProviderCompleteMethod      = "/nimi.runtime.v1.RuntimeIntegrationService/CompleteIntegrationProvider"
	protectedIntegrationManagementGetMethod         = "/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationManagement"
	protectedIntegrationConnectionPutMethod         = "/nimi.runtime.v1.RuntimeIntegrationService/PutIntegrationConnection"
	protectedIntegrationConnectionRemoveMethod      = "/nimi.runtime.v1.RuntimeIntegrationService/RemoveIntegrationConnection"
	protectedIntegrationPermissionSetMethod         = "/nimi.runtime.v1.RuntimeIntegrationService/SetIntegrationPermission"
	protectedIntegrationConnectionSetupStartMethod  = "/nimi.runtime.v1.RuntimeIntegrationService/StartIntegrationConnectionSetup"
	protectedIntegrationConnectionSetupGetMethod    = "/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationConnectionSetup"
	protectedIntegrationConnectionSetupSubmitMethod = "/nimi.runtime.v1.RuntimeIntegrationService/SubmitIntegrationConnectionSetup"
	protectedIntegrationConnectionSetupCancelMethod = "/nimi.runtime.v1.RuntimeIntegrationService/CancelIntegrationConnectionSetup"

	protectedOpenLocalAppSessionMethod            = "/nimi.runtime.v1.RuntimeAuthService/OpenLocalAppSession"
	protectedRenewLocalAppSessionMethod           = "/nimi.runtime.v1.RuntimeAuthService/RenewLocalAppSession"
	protectedRebindLocalAppSessionMethod          = "/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession"
	protectedWaitLocalAppSessionEndMethod         = "/nimi.runtime.v1.RuntimeAuthService/WaitLocalAppSessionEnd"
	protectedReadLocalAppStorageJSONMethod        = "/nimi.runtime.v1.RuntimeAppService/ReadLocalAppStorageJson"
	protectedWriteLocalAppStorageJSONMethod       = "/nimi.runtime.v1.RuntimeAppService/WriteLocalAppStorageJson"
	protectedRemoveLocalAppStorageJSONMethod      = "/nimi.runtime.v1.RuntimeAppService/RemoveLocalAppStorageJson"
	protectedStatLocalAppAssetMethod              = "/nimi.runtime.v1.RuntimeAppService/StatLocalAppAsset"
	protectedListLocalAppAssetsMethod             = "/nimi.runtime.v1.RuntimeAppService/ListLocalAppAssets"
	protectedWriteLocalAppAssetMethod             = "/nimi.runtime.v1.RuntimeAppService/WriteLocalAppAsset"
	protectedReadLocalAppAssetMethod              = "/nimi.runtime.v1.RuntimeAppService/ReadLocalAppAsset"
	protectedRemoveLocalAppAssetMethod            = "/nimi.runtime.v1.RuntimeAppService/RemoveLocalAppAsset"
	protectedMoveLocalAppAssetMethod              = "/nimi.runtime.v1.RuntimeAppService/MoveLocalAppAsset"
	protectedRevealLocalAppAssetMethod            = "/nimi.runtime.v1.RuntimeAppService/RevealLocalAppAsset"
	protectedAdoptLocalAppArtifactMethod          = "/nimi.runtime.v1.RuntimeAppService/AdoptLocalAppArtifact"
	protectedAgentIntroductionGetMethod           = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentIntroduction"
	protectedAgentReferenceListMethod             = "/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentReferences"
	protectedPersonalReadinessMethod              = "/nimi.runtime.v1.RuntimeAgentService/GetPersonalAgentReadiness"
	protectedPersonalPinMethod                    = "/nimi.runtime.v1.RuntimeAgentService/SetPersonalAgentPin"
	protectedCharacterSourceListMethod            = "/nimi.runtime.v1.RuntimeAgentService/ListLocalAppCharacterSources"
	protectedCharacterSourceConnectMethod         = "/nimi.runtime.v1.RuntimeAgentService/ConnectLocalAppCharacterSource"
	protectedDesktopAgentReferenceResolveMethod   = "/nimi.runtime.v1.RuntimeAgentService/ResolveDesktopAgentReference"
	protectedDisplayRequestMethod                 = "/nimi.runtime.v1.RuntimeAgentService/RequestLocalAppDisplay"
	protectedDisplayReceiveMethod                 = "/nimi.runtime.v1.RuntimeAgentService/ReceiveLocalAppDisplay"
	protectedOpenConversationMethod               = "/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppConversation"
	protectedSendConversationTurnMethod           = "/nimi.runtime.v1.RuntimeAgentService/SendLocalAppConversationTurn"
	protectedUploadConversationAttachmentMethod   = "/nimi.runtime.v1.RuntimeAgentService/UploadLocalAppConversationAttachment"
	protectedReadConversationArtifactMethod       = "/nimi.runtime.v1.RuntimeAgentService/ReadLocalAppConversationArtifact"
	protectedTranscribeConversationVoiceMethod    = "/nimi.runtime.v1.RuntimeAgentService/TranscribeLocalAppConversationVoice"
	protectedRenderConversationVoiceMethod        = "/nimi.runtime.v1.RuntimeAgentService/RenderLocalAppConversationVoice"
	protectedInterruptConversationTurnMethod      = "/nimi.runtime.v1.RuntimeAgentService/InterruptLocalAppConversationTurn"
	protectedSubscribeConversationMethod          = "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppConversationEvents"
	protectedConversationSnapshotMethod           = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppConversationSnapshot"
	protectedConversationMessageReadMethod        = "/nimi.runtime.v1.RuntimeAgentService/ReadLocalAppConversationMessage"
	protectedEmbodimentSnapshotMethod             = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppEmbodimentSnapshot"
	protectedSubscribeEmbodimentEventsMethod      = "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppEmbodimentEvents"
	protectedGetSharedAIConfigMethod              = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppSharedLocalAgentAIConfig"
	protectedOverwriteSharedAIConfigMethod        = "/nimi.runtime.v1.RuntimeAgentService/OverwriteLocalAppSharedLocalAgentAIConfig"
	protectedListSharedAIConfigOptionsMethod      = "/nimi.runtime.v1.RuntimeAgentService/ListLocalAppSharedLocalAgentAIConfigOptions"
	protectedAgentManagerSnapshotMethod           = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentManagerSnapshot"
	protectedAgentLifeSpaceSnapshotMethod         = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentLifeSpaceSnapshot"
	protectedAgentLifeSpaceUpdateMethod           = "/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentLifeSpaceSettings"
	protectedAutonomySnapshotMethod               = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentAutonomySnapshot"
	protectedUpdateAutonomyMethod                 = "/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentAutonomy"
	protectedConversationFollowUpMethod           = "/nimi.runtime.v1.RuntimeAgentService/CancelLocalAppConversationFollowUp"
	protectedUpdateConversationContextMethod      = "/nimi.runtime.v1.RuntimeAgentService/UpdateLocalAppAgentConversationContext"
	protectedPresentationSnapshotMethod           = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentPresentationSnapshot"
	protectedPresentationAssetMethod              = "/nimi.runtime.v1.RuntimeAgentService/GetAgentPresentationAsset"
	protectedCommitPresentationMethod             = "/nimi.runtime.v1.RuntimeAgentService/CommitLocalAppAgentPresentation"
	protectedInspectAgentMemoryMethod             = "/nimi.runtime.v1.RuntimeAgentService/InspectLocalAppAgentMemory"
	protectedCorrectAgentMemoryMethod             = "/nimi.runtime.v1.RuntimeAgentService/CorrectLocalAppAgentMemory"
	protectedForgetAgentMemoryMethod              = "/nimi.runtime.v1.RuntimeAgentService/ForgetLocalAppAgentMemory"
	protectedSwitchAgentMemoryMethod              = "/nimi.runtime.v1.RuntimeAgentService/SetLocalAppAgentMemoryEnabled"
	protectedDeleteAgentMemoryMethod              = "/nimi.runtime.v1.RuntimeAgentService/DeleteAllLocalAppAgentMemory"
	protectedStreamTextTurnMethod                 = "/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn"
	protectedExecuteLocalAppScenarioMethod        = "/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario"
	protectedSubmitScenarioJobMethod              = "/nimi.runtime.v1.RuntimeAiService/SubmitLocalAppScenarioJob"
	protectedGetScenarioJobMethod                 = "/nimi.runtime.v1.RuntimeAiService/GetLocalAppScenarioJob"
	protectedSubscribeScenarioJobMethod           = "/nimi.runtime.v1.RuntimeAiService/SubscribeLocalAppScenarioJobEvents"
	protectedCancelScenarioJobMethod              = "/nimi.runtime.v1.RuntimeAiService/CancelLocalAppScenarioJob"
	protectedReadLocalAppArtifactMethod           = "/nimi.runtime.v1.RuntimeAiService/ReadLocalAppArtifact"
	protectedUploadLocalAppArtifactMethod         = "/nimi.runtime.v1.RuntimeAiService/UploadLocalAppArtifact"
	protectedUploadLocalAppArtifactStreamMethod   = "/nimi.runtime.v1.RuntimeAiService/UploadLocalAppArtifactStream"
	protectedListLocalAppVoiceAssetsMethod        = "/nimi.runtime.v1.RuntimeAiService/ListLocalAppVoiceAssets"
	protectedDeleteLocalAppVoiceAssetMethod       = "/nimi.runtime.v1.RuntimeAiService/DeleteLocalAppVoiceAsset"
	protectedGetAppAIConfigMethod                 = "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig"
	protectedOverwriteAppAIConfigMethod           = "/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig"
	protectedListAppAIConfigOptionsMethod         = "/nimi.runtime.v1.RuntimeAiService/ListAppAIConfigOptions"
	protectedSeedAppAIConfigMethod                = "/nimi.runtime.v1.RuntimeAiService/SeedAppAIConfigFromAccountDefault"
	protectedDeleteAppAIConfigSlotMethod          = "/nimi.runtime.v1.RuntimeAiService/DeleteAppAIConfigSlot"
	protectedServeLocalAppTunnelMethod            = "/nimi.runtime.v1.RuntimeRemoteAccessService/ServeLocalAppTunnel"
	protectedGetRemoteAppTunnelStatusMethod       = "/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus"
	protectedRequestRemoteAppWakeMethod           = "/nimi.runtime.v1.RuntimeRemoteAccessService/RequestRemoteAppWake"
	protectedInvokeRealmUnaryMethod               = "/nimi.runtime.v1.RuntimeAccountService/InvokeRealmUnary"
	protectedListRealmChatsMethod                 = "/nimi.runtime.v1.RuntimeRealmRealtimeService/ListRealmChats"
	protectedOpenRealmRealtimeChannelMethod       = "/nimi.runtime.v1.RuntimeRealmRealtimeService/OpenRealmRealtimeChannel"
	protectedSubscribeRealmRealtimeEventsMethod   = "/nimi.runtime.v1.RuntimeRealmRealtimeService/SubscribeRealmRealtimeEvents"
	protectedAckRealmRealtimeEventsMethod         = "/nimi.runtime.v1.RuntimeRealmRealtimeService/AckRealmRealtimeEvents"
	protectedCloseRealmRealtimeSubscriptionMethod = "/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeSubscription"
	protectedCloseRealmRealtimeChannelMethod      = "/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeChannel"
	protectedOpenAIRealtimeMethod                 = "/nimi.runtime.v1.RuntimeAiRealtimeService/OpenRealtimeSession"
	protectedAppendAIRealtimeInputMethod          = "/nimi.runtime.v1.RuntimeAiRealtimeService/AppendRealtimeInput"
	protectedSubmitAIRealtimeOwnerControlMethod   = "/nimi.runtime.v1.RuntimeAiRealtimeService/SubmitRealtimeOwnerControl"
	protectedReadAIRealtimeEventsMethod           = "/nimi.runtime.v1.RuntimeAiRealtimeService/ReadRealtimeEvents"
	protectedInterruptAIRealtimeOutputMethod      = "/nimi.runtime.v1.RuntimeAiRealtimeService/InterruptRealtimeOutput"
	protectedCloseAIRealtimeMethod                = "/nimi.runtime.v1.RuntimeAiRealtimeService/CloseRealtimeSession"
	protectedOpenVideoSessionMethod               = "/nimi.runtime.v1.RuntimeAiVideoSessionService/OpenVideoSession"
	protectedVisualSessionOpenMethod              = "/nimi.runtime.v1.RuntimeAiVisualSessionService/OpenVisualSession"
	protectedVisualSessionAppendMethod            = "/nimi.runtime.v1.RuntimeAiVisualSessionService/AppendVisualSessionInput"
	protectedVisualSessionInterruptMethod         = "/nimi.runtime.v1.RuntimeAiVisualSessionService/InterruptVisualSession"
	protectedVisualSessionCloseMethod             = "/nimi.runtime.v1.RuntimeAiVisualSessionService/CloseVisualSession"
	protectedReadVisualSessionEventsMethod        = "/nimi.runtime.v1.RuntimeAiVisualSessionService/ReadVisualSessionEvents"
	protectedSubmitVideoSessionFrameMethod        = "/nimi.runtime.v1.RuntimeAiVideoSessionService/SubmitVideoSessionFrame"
	protectedReadVideoSessionResultMethod         = "/nimi.runtime.v1.RuntimeAiVideoSessionService/ReadVideoSessionResult"
	protectedCloseVideoSessionMethod              = "/nimi.runtime.v1.RuntimeAiVideoSessionService/CloseVideoSession"
	protectedOpenAgentRealtimeMethod              = "/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppAgentRealtime"
	protectedAppendAgentRealtimeInputMethod       = "/nimi.runtime.v1.RuntimeAgentService/AppendLocalAppAgentRealtimeInput"
	protectedSubscribeAgentRealtimeEventsMethod   = "/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentRealtimeEvents"
	protectedGetAgentRealtimeStatusMethod         = "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentRealtimeStatus"
	protectedInterruptAgentRealtimeOutputMethod   = "/nimi.runtime.v1.RuntimeAgentService/InterruptLocalAppAgentRealtimeOutput"
	protectedCloseAgentRealtimeMethod             = "/nimi.runtime.v1.RuntimeAgentService/CloseLocalAppAgentRealtime"
	protectedPutAppActivityMethod                 = "/nimi.runtime.v1.RuntimeAppActivityService/PutAppActivity"
	protectedListAppActivitiesMethod              = "/nimi.runtime.v1.RuntimeAppActivityService/ListAppActivities"
	protectedSubscribeAppActivityChangesMethod    = "/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityChanges"
	protectedMarkAppActivityReadMethod            = "/nimi.runtime.v1.RuntimeAppActivityService/MarkAppActivityRead"
	protectedOpenAppActivityMethod                = "/nimi.runtime.v1.RuntimeAppActivityService/OpenAppActivity"
	protectedSubscribeAppActivityOpenRequests     = "/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityOpenRequests"
	protectedCompleteAppActivityOpenRequest       = "/nimi.runtime.v1.RuntimeAppActivityService/CompleteAppActivityOpenRequest"
	protectedResolveAppActivityOpenLaunch         = "/nimi.runtime.v1.RuntimeAppActivityService/ResolveAppActivityOpenLaunch"
	protectedAgentSessionHandoffReceiverGetMethod = "/nimi.runtime.v1.AgentSessionService/GetSelectedPcWorkHandoffReceiver"
	protectedAgentSessionRouteSubmitMethod        = "/nimi.runtime.v1.AgentSessionService/RouteAndSubmitInput"
	protectedAgentSessionSplitRedirectMethod      = "/nimi.runtime.v1.AgentSessionService/SplitOrRedirectInput"
	protectedAgentSessionSubmissionLookupMethod   = "/nimi.runtime.v1.AgentSessionService/LookupSessionSubmission"
	protectedAgentSessionAttachmentUploadMethod   = "/nimi.runtime.v1.AgentSessionService/UploadWorkAttachment"
	protectedAgentSessionAttachmentReadMethod     = "/nimi.runtime.v1.AgentSessionService/ReadWorkAttachment"
	protectedAgentSessionGetMethod                = "/nimi.runtime.v1.AgentSessionService/GetSession"
	protectedAgentSessionListMethod               = "/nimi.runtime.v1.AgentSessionService/ListSessions"
	protectedAgentSessionUpdateMethod             = "/nimi.runtime.v1.AgentSessionService/UpdateSession"
	protectedAgentSessionDeleteMethod             = "/nimi.runtime.v1.AgentSessionService/DeleteSession"
	protectedAgentSessionOverviewWatchMethod      = "/nimi.runtime.v1.AgentSessionService/WatchSessionOverview"
	protectedAgentSessionBrainEventsMethod        = "/nimi.runtime.v1.AgentSessionService/SubscribeBrainSessionEvents"
	protectedAgentSessionBrainTurnStopMethod      = "/nimi.runtime.v1.AgentSessionService/StopBrainSessionTurn"
	protectedAgentBodyRegisterMethod              = "/nimi.runtime.v1.AgentSessionService/RegisterBodyCarrier"
	protectedAgentBodyHeartbeatMethod             = "/nimi.runtime.v1.AgentSessionService/HeartbeatBodyCarrier"
	protectedAgentBodyUnregisterMethod            = "/nimi.runtime.v1.AgentSessionService/UnregisterBodyCarrier"
	protectedAgentBodyOutboxSubscribeMethod       = "/nimi.runtime.v1.AgentSessionService/SubscribeBodyOutbox"
	protectedAgentBodyOutboxAckMethod             = "/nimi.runtime.v1.AgentSessionService/AckBodyOutbox"
	protectedAgentBodySideEffectAuthorizeMethod   = "/nimi.runtime.v1.AgentSessionService/AuthorizeBodySideEffect"
	protectedAgentBodyStepStreamMethod            = "/nimi.runtime.v1.AgentSessionService/StreamLocalAgentBodyStep"
	protectedAgentBodyProjectionReportMethod      = "/nimi.runtime.v1.AgentSessionService/ReportBodySessionProjection"
)

type protectedLocalAppAdmission interface {
	AdmitLocalAppIngress(context.Context, localappop.Ingress) error
	AuthorizeLocalAppIngress(context.Context, localappop.Ingress) (context.Context, error)
}

type protectedLocalAppMethodPolicy struct {
	transport         protectedlocal.TransportClass
	role              protectedlocal.OriginRole
	missingRoleReason runtimev1.ReasonCode
}

var protectedLocalAppUnaryMethodPolicies = map[string]protectedLocalAppMethodPolicy{
	protectedAgentWorkReferenceListMethod:           localAppSessionMethodPolicy(),
	protectedAgentWorkStartMethod:                   localAppSessionMethodPolicy(),
	protectedAgentWorkGetMethod:                     localAppSessionMethodPolicy(),
	protectedAgentWorkStatusGetMethod:               localAppSessionMethodPolicy(),
	protectedAgentWorkToolCallsListMethod:           localAppSessionMethodPolicy(),
	protectedAgentWorkToolResultSubmitMethod:        localAppSessionMethodPolicy(),
	protectedAgentWorkCancelMethod:                  localAppSessionMethodPolicy(),
	protectedIntegrationCatalogListMethod:           localAppSessionMethodPolicy(),
	protectedIntegrationConnectionListMethod:        localAppSessionMethodPolicy(),
	protectedIntegrationCallInvokeMethod:            localAppSessionMethodPolicy(),
	protectedIntegrationCallGetMethod:               localAppSessionMethodPolicy(),
	protectedIntegrationCallListMethod:              localAppSessionMethodPolicy(),
	protectedIntegrationCallCancelMethod:            localAppSessionMethodPolicy(),
	protectedIntegrationProviderRegisterMethod:      localAppSessionMethodPolicy(),
	protectedIntegrationProviderUnregisterMethod:    localAppSessionMethodPolicy(),
	protectedIntegrationProviderPollMethod:          localAppSessionMethodPolicy(),
	protectedIntegrationProviderCompleteMethod:      localAppSessionMethodPolicy(),
	protectedIntegrationManagementGetMethod:         localAppSessionMethodPolicy(),
	protectedIntegrationConnectionPutMethod:         localAppSessionMethodPolicy(),
	protectedIntegrationConnectionRemoveMethod:      localAppSessionMethodPolicy(),
	protectedIntegrationPermissionSetMethod:         localAppSessionMethodPolicy(),
	protectedIntegrationConnectionSetupStartMethod:  localAppSessionMethodPolicy(),
	protectedIntegrationConnectionSetupGetMethod:    localAppSessionMethodPolicy(),
	protectedIntegrationConnectionSetupSubmitMethod: localAppSessionMethodPolicy(),
	protectedIntegrationConnectionSetupCancelMethod: localAppSessionMethodPolicy(),

	protectedOpenLocalAppSessionMethod: {
		transport: protectedlocal.TransportLocalAppBootstrap, role: protectedlocal.RoleLocalAppProcess,
		missingRoleReason: runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH,
	},
	protectedRenewLocalAppSessionMethod:           localAppSessionMethodPolicy(),
	protectedRebindLocalAppSessionMethod:          localAppSessionMethodPolicy(),
	protectedWaitLocalAppSessionEndMethod:         localAppSessionMethodPolicy(),
	protectedReadLocalAppStorageJSONMethod:        localAppSessionMethodPolicy(),
	protectedWriteLocalAppStorageJSONMethod:       localAppSessionMethodPolicy(),
	protectedRemoveLocalAppStorageJSONMethod:      localAppSessionMethodPolicy(),
	protectedStatLocalAppAssetMethod:              localAppSessionMethodPolicy(),
	protectedListLocalAppAssetsMethod:             localAppSessionMethodPolicy(),
	protectedRemoveLocalAppAssetMethod:            localAppSessionMethodPolicy(),
	protectedMoveLocalAppAssetMethod:              localAppSessionMethodPolicy(),
	protectedRevealLocalAppAssetMethod:            localAppSessionMethodPolicy(),
	protectedPersonaMediaStoreMethod:              localAppSessionMethodPolicy(),
	protectedPersonaMediaInspectMethod:            localAppSessionMethodPolicy(),
	protectedPersonaMediaAccessMethod:             localAppSessionMethodPolicy(),
	protectedPersonaReadinessMethod:               localAppSessionMethodPolicy(),
	protectedAdoptLocalAppArtifactMethod:          localAppSessionMethodPolicy(),
	protectedAgentIntroductionGetMethod:           localAppSessionMethodPolicy(),
	protectedAgentReferenceListMethod:             localAppSessionMethodPolicy(),
	protectedPersonalReadinessMethod:              localAppSessionMethodPolicy(),
	protectedPersonalPinMethod:                    localAppSessionMethodPolicy(),
	protectedCharacterSourceListMethod:            localAppSessionMethodPolicy(),
	protectedCharacterSourceConnectMethod:         localAppSessionMethodPolicy(),
	protectedDisplayRequestMethod:                 localAppSessionMethodPolicy(),
	protectedDisplayReceiveMethod:                 localAppSessionMethodPolicy(),
	protectedOpenConversationMethod:               localAppSessionMethodPolicy(),
	protectedSendConversationTurnMethod:           localAppSessionMethodPolicy(),
	protectedUploadConversationAttachmentMethod:   localAppSessionMethodPolicy(),
	protectedReadConversationArtifactMethod:       localAppSessionMethodPolicy(),
	protectedTranscribeConversationVoiceMethod:    localAppSessionMethodPolicy(),
	protectedRenderConversationVoiceMethod:        localAppSessionMethodPolicy(),
	protectedInterruptConversationTurnMethod:      localAppSessionMethodPolicy(),
	protectedConversationSnapshotMethod:           localAppSessionMethodPolicy(),
	protectedConversationMessageReadMethod:        localAppSessionMethodPolicy(),
	protectedEmbodimentSnapshotMethod:             localAppSessionMethodPolicy(),
	protectedGetSharedAIConfigMethod:              localAppSessionMethodPolicy(),
	protectedOverwriteSharedAIConfigMethod:        localAppSessionMethodPolicy(),
	protectedListSharedAIConfigOptionsMethod:      localAppSessionMethodPolicy(),
	protectedAgentManagerSnapshotMethod:           localAppSessionMethodPolicy(),
	protectedAgentLifeSpaceSnapshotMethod:         localAppSessionMethodPolicy(),
	protectedAgentLifeSpaceUpdateMethod:           localAppSessionMethodPolicy(),
	protectedAutonomySnapshotMethod:               localAppSessionMethodPolicy(),
	protectedUpdateAutonomyMethod:                 localAppSessionMethodPolicy(),
	protectedConversationFollowUpMethod:           localAppSessionMethodPolicy(),
	protectedUpdateConversationContextMethod:      localAppSessionMethodPolicy(),
	protectedPresentationSnapshotMethod:           localAppSessionMethodPolicy(),
	protectedInspectAgentMemoryMethod:             localAppSessionMethodPolicy(),
	protectedCorrectAgentMemoryMethod:             localAppSessionMethodPolicy(),
	protectedForgetAgentMemoryMethod:              localAppSessionMethodPolicy(),
	protectedSwitchAgentMemoryMethod:              localAppSessionMethodPolicy(),
	protectedDeleteAgentMemoryMethod:              localAppSessionMethodPolicy(),
	protectedExecuteLocalAppScenarioMethod:        localAppSessionMethodPolicy(),
	protectedSubmitScenarioJobMethod:              localAppSessionMethodPolicy(),
	protectedGetScenarioJobMethod:                 localAppSessionMethodPolicy(),
	protectedCancelScenarioJobMethod:              localAppSessionMethodPolicy(),
	protectedReadLocalAppArtifactMethod:           localAppSessionMethodPolicy(),
	protectedUploadLocalAppArtifactMethod:         localAppSessionMethodPolicy(),
	protectedListLocalAppVoiceAssetsMethod:        localAppSessionMethodPolicy(),
	protectedDeleteLocalAppVoiceAssetMethod:       localAppSessionMethodPolicy(),
	protectedGetAppAIConfigMethod:                 localAppSessionMethodPolicy(),
	protectedOverwriteAppAIConfigMethod:           localAppSessionMethodPolicy(),
	protectedListAppAIConfigOptionsMethod:         localAppSessionMethodPolicy(),
	protectedSeedAppAIConfigMethod:                localAppSessionMethodPolicy(),
	protectedDeleteAppAIConfigSlotMethod:          localAppSessionMethodPolicy(),
	protectedInvokeRealmUnaryMethod:               localAppSessionMethodPolicy(),
	protectedListRealmChatsMethod:                 localAppSessionMethodPolicy(),
	protectedOpenRealmRealtimeChannelMethod:       localAppSessionMethodPolicy(),
	protectedAckRealmRealtimeEventsMethod:         localAppSessionMethodPolicy(),
	protectedCloseRealmRealtimeSubscriptionMethod: localAppSessionMethodPolicy(),
	protectedCloseRealmRealtimeChannelMethod:      localAppSessionMethodPolicy(),
	protectedOpenAIRealtimeMethod:                 localAppSessionMethodPolicy(),
	protectedAppendAIRealtimeInputMethod:          localAppSessionMethodPolicy(),
	protectedSubmitAIRealtimeOwnerControlMethod:   localAppSessionMethodPolicy(),
	protectedInterruptAIRealtimeOutputMethod:      localAppSessionMethodPolicy(),
	protectedCloseAIRealtimeMethod:                localAppSessionMethodPolicy(),
	protectedOpenVideoSessionMethod:               localAppSessionMethodPolicy(),
	protectedVisualSessionOpenMethod:              localAppSessionMethodPolicy(),
	protectedVisualSessionAppendMethod:            localAppSessionMethodPolicy(),
	protectedVisualSessionInterruptMethod:         localAppSessionMethodPolicy(),
	protectedVisualSessionCloseMethod:             localAppSessionMethodPolicy(),
	protectedSubmitVideoSessionFrameMethod:        localAppSessionMethodPolicy(),
	protectedReadVideoSessionResultMethod:         localAppSessionMethodPolicy(),
	protectedCloseVideoSessionMethod:              localAppSessionMethodPolicy(),
	protectedOpenAgentRealtimeMethod:              localAppSessionMethodPolicy(),
	protectedAppendAgentRealtimeInputMethod:       localAppSessionMethodPolicy(),
	protectedGetAgentRealtimeStatusMethod:         localAppSessionMethodPolicy(),
	protectedInterruptAgentRealtimeOutputMethod:   localAppSessionMethodPolicy(),
	protectedCloseAgentRealtimeMethod:             localAppSessionMethodPolicy(),
	protectedPutAppActivityMethod:                 localAppSessionMethodPolicy(),
	protectedListAppActivitiesMethod:              localAppSessionMethodPolicy(),
	protectedMarkAppActivityReadMethod:            localAppSessionMethodPolicy(),
	protectedCompleteAppActivityOpenRequest:       localAppSessionMethodPolicy(),
	protectedResolveAppActivityOpenLaunch:         localAppSessionMethodPolicy(),
	protectedAgentSessionHandoffReceiverGetMethod: localAppSessionMethodPolicy(),
	protectedAgentSessionRouteSubmitMethod:        localAppSessionMethodPolicy(),
	protectedAgentSessionSplitRedirectMethod:      localAppSessionMethodPolicy(),
	protectedAgentSessionSubmissionLookupMethod:   localAppSessionMethodPolicy(),
	protectedAgentSessionAttachmentUploadMethod:   localAppSessionMethodPolicy(),
	protectedAgentSessionAttachmentReadMethod:     localAppSessionMethodPolicy(),
	protectedAgentSessionGetMethod:                localAppSessionMethodPolicy(),
	protectedAgentSessionListMethod:               localAppSessionMethodPolicy(),
	protectedAgentSessionUpdateMethod:             localAppSessionMethodPolicy(),
	protectedAgentSessionDeleteMethod:             localAppSessionMethodPolicy(),
	protectedAgentSessionBrainTurnStopMethod:      localAppSessionMethodPolicy(),
	protectedAgentBodyRegisterMethod:              localAppSessionMethodPolicy(),
	protectedAgentBodyHeartbeatMethod:             localAppSessionMethodPolicy(),
	protectedAgentBodyUnregisterMethod:            localAppSessionMethodPolicy(),
	protectedAgentBodyOutboxAckMethod:             localAppSessionMethodPolicy(),
	protectedAgentBodySideEffectAuthorizeMethod:   localAppSessionMethodPolicy(),
	protectedAgentBodyProjectionReportMethod:      localAppSessionMethodPolicy(),
}

var protectedLocalAppStreamMethodPolicies = map[string]protectedLocalAppMethodPolicy{
	protectedUploadLocalAppArtifactStreamMethod: localAppSessionMethodPolicy(),
	protectedReadVisualSessionEventsMethod:      localAppSessionMethodPolicy(),
	protectedAgentWorkEventsSubscribeMethod:     localAppSessionMethodPolicy(),
	protectedIntegrationSnapshotsMethod:         localAppSessionMethodPolicy(),
	protectedSubscribeConversationMethod:        localAppSessionMethodPolicy(),
	protectedSubscribeEmbodimentEventsMethod:    localAppSessionMethodPolicy(),
	protectedStreamTextTurnMethod:               localAppSessionMethodPolicy(),
	protectedSubscribeScenarioJobMethod:         localAppSessionMethodPolicy(),
	protectedWriteLocalAppAssetMethod:           localAppSessionMethodPolicy(),
	protectedReadLocalAppAssetMethod:            localAppSessionMethodPolicy(),
	protectedPresentationAssetMethod:            localAppSessionMethodPolicy(),
	protectedCommitPresentationMethod:           localAppSessionMethodPolicy(),
	protectedSubscribeRealmRealtimeEventsMethod: localAppSessionMethodPolicy(),
	protectedReadAIRealtimeEventsMethod:         localAppSessionMethodPolicy(),
	protectedSubscribeAgentRealtimeEventsMethod: localAppSessionMethodPolicy(),
	protectedSubscribeAppActivityChangesMethod:  localAppSessionMethodPolicy(),
	protectedOpenAppActivityMethod:              localAppSessionMethodPolicy(),
	protectedSubscribeAppActivityOpenRequests:   localAppSessionMethodPolicy(),
	protectedAgentSessionOverviewWatchMethod:    localAppSessionMethodPolicy(),
	protectedAgentSessionBrainEventsMethod:      localAppSessionMethodPolicy(),
	protectedAgentBodyOutboxSubscribeMethod:     localAppSessionMethodPolicy(),
	protectedAgentBodyStepStreamMethod:          localAppSessionMethodPolicy(),
	protectedServeLocalAppTunnelMethod:          localAppSessionMethodPolicy(),
}

func localAppSessionMethodPolicy() protectedLocalAppMethodPolicy {
	return protectedLocalAppMethodPolicy{transport: protectedlocal.TransportLocalAppHost, role: protectedlocal.RoleLocalAppSession, missingRoleReason: runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED}
}

func protectedLocalAppUnaryMethodAllowed(method string) bool {
	_, allowed := protectedLocalAppUnaryMethodPolicies[method]
	return allowed
}

func protectedLocalAppStreamMethodAllowed(method string) bool {
	_, allowed := protectedLocalAppStreamMethodPolicies[method]
	return allowed
}

type protectedLocalAppNetConn struct {
	net.Conn
	connection *protectedlocal.LocalAppConnection
	closeOnce  sync.Once
	closeErr   error
}

func (connection *protectedLocalAppNetConn) Close() error {
	if connection == nil {
		return nil
	}
	connection.closeOnce.Do(func() {
		if connection.Conn != nil {
			connection.closeErr = connection.Conn.Close()
		}
		if connection.connection != nil {
			connection.connection.Revoke()
		}
	})
	return connection.closeErr
}

type nativeVerifiedLocalAppListener struct{ net.Listener }

func (listener *nativeVerifiedLocalAppListener) Accept() (net.Conn, error) {
	if listener == nil || listener.Listener == nil {
		return nil, fmt.Errorf("verified native local-app listener is required")
	}
	raw, err := listener.Listener.Accept()
	if err != nil {
		return nil, err
	}
	connection, ok := protectedlocal.NativeLocalAppConnectionFromNetConn(raw)
	if !ok {
		_ = raw.Close()
		return nil, fmt.Errorf("native local-app listener returned an unverified connection")
	}
	return &protectedLocalAppNetConn{Conn: raw, connection: connection}, nil
}

type protectedLocalAppAuthInfo struct {
	connection *protectedlocal.LocalAppConnection
}

func (*protectedLocalAppAuthInfo) AuthType() string { return "nimi-protected-local-app-v1" }

type protectedLocalAppTransportCredentials struct {
	refusals *transportRefusalAudit
}

func (protectedLocalAppTransportCredentials) ClientHandshake(context.Context, string, net.Conn) (net.Conn, credentials.AuthInfo, error) {
	return nil, nil, fmt.Errorf("protected local-app transport credentials are server-only")
}

func (creds protectedLocalAppTransportCredentials) ServerHandshake(raw net.Conn) (net.Conn, credentials.AuthInfo, error) {
	connection, ok := raw.(*protectedLocalAppNetConn)
	if !ok || connection == nil || connection.Conn == nil || connection.connection == nil || !connection.connection.Live() {
		creds.refusals.recordHandshake(runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH)
		return nil, nil, fmt.Errorf("protected local-app transport requires a live native verified connection")
	}
	return raw, &protectedLocalAppAuthInfo{connection: connection.connection}, nil
}

func (protectedLocalAppTransportCredentials) Info() credentials.ProtocolInfo {
	return credentials.ProtocolInfo{SecurityProtocol: "nimi-protected-local-app", SecurityVersion: "1"}
}
func (creds protectedLocalAppTransportCredentials) Clone() credentials.TransportCredentials {
	return protectedLocalAppTransportCredentials{refusals: creds.refusals}
}
func (protectedLocalAppTransportCredentials) OverrideServerName(string) error {
	return fmt.Errorf("protected local-app transport has no portable server name")
}

func newProtectedLocalAppRPCServer(runtimeControlService runtimev1.RuntimeServiceControlServiceServer, authService runtimev1.RuntimeAuthServiceServer, accountService runtimev1.RuntimeAccountServiceServer, realmRealtimeService runtimev1.RuntimeRealmRealtimeServiceServer, localService runtimev1.RuntimeLocalServiceServer, aiService runtimev1.RuntimeAiServiceServer, agentService runtimev1.RuntimeAgentServiceServer, appService runtimev1.RuntimeAppServiceServer, rpcRegistry *activeRPCRegistry, refusals *transportRefusalAudit) *grpc.Server {
	admission, _ := appService.(protectedLocalAppAdmission)
	// Refusals decided by this chain are recorded; admitted calls are recorded
	// only by their owners.
	transportUnary := refusals.unary(newUnaryProtectedLocalAppTransportInterceptor(admission))
	transportStream := refusals.stream(newStreamProtectedLocalAppTransportInterceptor(admission))
	server := grpc.NewServer(
		grpc.Creds(protectedLocalAppTransportCredentials{refusals: refusals}),
		grpc.KeepaliveEnforcementPolicy(protectedGRPCKeepalivePolicy()),
		grpc.MaxRecvMsgSize(maxProtectedLocalAppRecvMessageBytes),
		grpc.MaxSendMsgSize(maxGRPCSendMessageBytes), grpc.MaxConcurrentStreams(maxGRPCConcurrentStreams),
		grpc.ChainUnaryInterceptor(newUnaryActivityInterceptor(rpcRegistry), transportUnary),
		grpc.ChainStreamInterceptor(newStreamActivityInterceptor(rpcRegistry), transportStream),
	)
	runtimev1.RegisterRuntimeServiceControlServiceServer(server, runtimeControlService)
	runtimev1.RegisterRuntimeAuthServiceServer(server, authService)
	runtimev1.RegisterRuntimeAccountServiceServer(server, accountService)
	runtimev1.RegisterRuntimeRealmRealtimeServiceServer(server, realmRealtimeService)
	runtimev1.RegisterRuntimeLocalServiceServer(server, localService)
	runtimev1.RegisterRuntimeAiServiceServer(server, aiService)
	if realtimeService, ok := aiService.(runtimev1.RuntimeAiRealtimeServiceServer); ok {
		runtimev1.RegisterRuntimeAiRealtimeServiceServer(server, realtimeService)
	}
	if visualService, ok := aiService.(runtimev1.RuntimeAiVisualSessionServiceServer); ok {
		runtimev1.RegisterRuntimeAiVisualSessionServiceServer(server, visualService)
	}
	if videoService, ok := aiService.(runtimev1.RuntimeAiVideoSessionServiceServer); ok {
		runtimev1.RegisterRuntimeAiVideoSessionServiceServer(server, videoService)
	}
	runtimev1.RegisterRuntimeAgentServiceServer(server, agentService)
	runtimev1.RegisterRuntimeAppServiceServer(server, appService)
	return server
}

func newUnaryProtectedLocalAppTransportInterceptor(admissions ...protectedLocalAppAdmission) grpc.UnaryServerInterceptor {
	var admission protectedLocalAppAdmission
	if len(admissions) == 1 {
		admission = admissions[0]
	}
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if info == nil {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		policy, allowed := protectedLocalAppUnaryMethodPolicies[info.FullMethod]
		if !allowed {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		connection, err := protectedLocalAppConnectionFromPeer(ctx)
		if err != nil {
			return nil, err
		}
		if !protectedLocalAppPolicyAllows(connection, policy) {
			return nil, protectedLocalAppRoleError(policy.missingRoleReason)
		}
		protectedContext := protectedlocal.ContextWithLocalAppConnection(ctx, connection)
		if formalAppSessionMethod(info.FullMethod) {
			if protectedLocalAppRequestHasCallerAssertionForMethod(protectedContext, req, info.FullMethod) {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
			}
			return handler(protectedContext, req)
		}
		if protectedLocalAppRequestHasCallerAssertionForMethod(protectedContext, req, info.FullMethod) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
		if admission == nil {
			return nil, protectedLocalAppUnavailable()
		}
		ingress := protectedLocalAppUnaryIngress(info.FullMethod, req)
		authorizedContext, err := admission.AuthorizeLocalAppIngress(protectedContext, ingress)
		if err != nil {
			return nil, err
		}
		if err := authorizeProtectedLocalAppRealtimeResource(authorizedContext, connection, info.FullMethod, req, info.Server); err != nil {
			return nil, err
		}
		if protectedLocalAppOwnerEnabled(info.FullMethod, req, ingress) {
			response, handlerErr := handler(authorizedContext, req)
			if handlerErr != nil {
				return nil, handlerErr
			}
			if err := updateProtectedLocalAppRealtimeResource(authorizedContext, connection, info.FullMethod, req, response, info.Server); err != nil {
				return nil, err
			}
			return response, nil
		}
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
	}
}

type protectedLocalAppServerStream struct {
	grpc.ServerStream
	ctx               context.Context
	connection        *protectedlocal.LocalAppConnection
	method            string
	admission         protectedLocalAppAdmission
	deferredAuthorize bool
}

func (stream *protectedLocalAppServerStream) Context() context.Context { return stream.ctx }

func (stream *protectedLocalAppServerStream) RecvMsg(message any) error {
	if err := stream.ServerStream.RecvMsg(message); err != nil {
		return err
	}
	if protectedLocalAppRequestHasCallerAssertionForMethod(stream.ctx, message, stream.method) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if stream.deferredAuthorize {
		if stream.admission == nil {
			return protectedLocalAppUnavailable()
		}
		ingress := protectedLocalAppStreamIngressForRequest(stream.method, message)
		authorizedContext, err := stream.admission.AuthorizeLocalAppIngress(stream.ctx, ingress)
		if err != nil {
			return err
		}
		stream.ctx = authorizedContext
		stream.deferredAuthorize = false
	}
	if err := authorizeProtectedLocalAppRealtimeResource(stream.ctx, stream.connection, stream.method, message); err != nil {
		return err
	}
	return nil
}

func newStreamProtectedLocalAppTransportInterceptor(admissions ...protectedLocalAppAdmission) grpc.StreamServerInterceptor {
	var admission protectedLocalAppAdmission
	if len(admissions) == 1 {
		admission = admissions[0]
	}
	return func(service any, stream grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		if info == nil {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		policy, allowed := protectedLocalAppStreamMethodPolicies[info.FullMethod]
		if !allowed {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
		}
		connection, err := protectedLocalAppConnectionFromPeer(stream.Context())
		if err != nil {
			return err
		}
		if !protectedLocalAppPolicyAllows(connection, policy) {
			return protectedLocalAppRoleError(policy.missingRoleReason)
		}
		if admission == nil {
			return protectedLocalAppUnavailable()
		}
		protectedContext := protectedlocal.ContextWithLocalAppConnection(stream.Context(), connection)
		if protectedLocalAppMetadataHasCallerAssertion(protectedContext) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
		if info.FullMethod == protectedAgentBodyOutboxSubscribeMethod || info.FullMethod == protectedAgentBodyStepStreamMethod {
			return handler(service, &protectedLocalAppServerStream{
				ServerStream:      stream,
				ctx:               protectedContext,
				connection:        connection,
				method:            info.FullMethod,
				admission:         admission,
				deferredAuthorize: true,
			})
		}
		authorizedContext, err := admission.AuthorizeLocalAppIngress(
			protectedContext,
			protectedLocalAppStreamIngress(info.FullMethod),
		)
		if err != nil {
			return err
		}
		return handler(service, &protectedLocalAppServerStream{
			ServerStream: stream,
			ctx:          authorizedContext,
			connection:   connection,
			method:       info.FullMethod,
		})
	}
}

func protectedLocalAppUnaryIngress(method string, request any) localappop.Ingress {
	switch method {
	case protectedAgentWorkReferenceListMethod:
		return localappop.IngressAgentWorkReferenceList
	case protectedAgentWorkStartMethod:
		return localappop.IngressAgentWorkStart
	case protectedAgentWorkGetMethod:
		return localappop.IngressAgentWorkGet
	case protectedAgentWorkStatusGetMethod:
		return localappop.IngressAgentWorkStatusGet
	case protectedAgentWorkToolCallsListMethod:
		return localappop.IngressAgentWorkToolCallsList
	case protectedAgentWorkToolResultSubmitMethod:
		return localappop.IngressAgentWorkToolResultSubmit
	case protectedAgentWorkCancelMethod:
		return localappop.IngressAgentWorkCancel
	case protectedAgentSessionHandoffReceiverGetMethod:
		return localappop.IngressAgentSessionHandoffReceiverGet
	case protectedAgentSessionRouteSubmitMethod:
		return localappop.IngressAgentSessionRouteSubmit
	case protectedAgentSessionSplitRedirectMethod:
		return localappop.IngressAgentSessionSplitRedirect
	case protectedAgentSessionSubmissionLookupMethod:
		return localappop.IngressAgentSessionSubmissionLookup
	case protectedAgentSessionAttachmentUploadMethod:
		return localappop.IngressAgentSessionAttachmentUpload
	case protectedAgentSessionAttachmentReadMethod:
		if r, ok := request.(*runtimev1.ReadWorkAttachmentRequest); ok && (r.DeviceId != "" || r.CapabilityNamespace != "" || r.LeaseEpoch != 0) {
			return localappop.IngressAgentBodyPCAttachmentRead
		}
		return localappop.IngressAgentSessionAttachmentRead
	case protectedAgentSessionGetMethod:
		return localappop.IngressAgentSessionGet
	case protectedAgentSessionListMethod:
		return localappop.IngressAgentSessionList
	case protectedAgentSessionUpdateMethod:
		return localappop.IngressAgentSessionUpdate
	case protectedAgentSessionDeleteMethod:
		return localappop.IngressAgentSessionDelete
	case protectedAgentSessionBrainTurnStopMethod:
		return localappop.IngressAgentSessionBrainTurnStop
	case protectedAgentBodyRegisterMethod:
		if r, ok := request.(*runtimev1.RegisterBodyCarrierRequest); ok && strings.HasPrefix(strings.TrimSpace(r.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppRegister
		}
		return localappop.IngressAgentBodyPCRegister
	case protectedAgentBodyHeartbeatMethod:
		if r, ok := request.(*runtimev1.HeartbeatBodyCarrierRequest); ok && strings.HasPrefix(strings.TrimSpace(r.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppHeartbeat
		}
		return localappop.IngressAgentBodyPCHeartbeat
	case protectedAgentBodyUnregisterMethod:
		if r, ok := request.(*runtimev1.UnregisterBodyCarrierRequest); ok && strings.HasPrefix(strings.TrimSpace(r.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppUnregister
		}
		return localappop.IngressAgentBodyPCUnregister
	case protectedAgentBodyOutboxAckMethod:
		if r, ok := request.(*runtimev1.AckBodyOutboxRequest); ok && strings.HasPrefix(strings.TrimSpace(r.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppOutboxAck
		}
		return localappop.IngressAgentBodyPCOutboxAck
	case protectedAgentBodySideEffectAuthorizeMethod:
		if r, ok := request.(*runtimev1.AuthorizeBodySideEffectRequest); ok && strings.HasPrefix(strings.TrimSpace(r.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppSideEffectAuthorize
		}
		return localappop.IngressAgentBodyPCSideEffectAuthorize
	case protectedAgentBodyProjectionReportMethod:
		if r, ok := request.(*runtimev1.ReportBodySessionProjectionRequest); ok && strings.HasPrefix(strings.TrimSpace(r.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppProjectionReport
		}
		return localappop.IngressAgentBodyPCProjectionReport
	case protectedIntegrationCatalogListMethod:
		return localappop.IngressIntegrationCatalogList
	case protectedIntegrationConnectionListMethod:
		return localappop.IngressIntegrationConnectionList
	case protectedIntegrationCallInvokeMethod:
		return localappop.IngressIntegrationCallInvoke
	case protectedIntegrationCallGetMethod:
		return localappop.IngressIntegrationCallGet
	case protectedIntegrationCallListMethod:
		return localappop.IngressIntegrationCallList
	case protectedIntegrationCallCancelMethod:
		return localappop.IngressIntegrationCallCancel
	case protectedIntegrationProviderRegisterMethod:
		return localappop.IngressIntegrationProviderRegister
	case protectedIntegrationProviderUnregisterMethod:
		return localappop.IngressIntegrationProviderUnregister
	case protectedIntegrationProviderPollMethod:
		return localappop.IngressIntegrationProviderPoll
	case protectedIntegrationProviderCompleteMethod:
		return localappop.IngressIntegrationProviderComplete
	case protectedIntegrationManagementGetMethod:
		return localappop.IngressIntegrationManagementGet
	case protectedIntegrationConnectionPutMethod:
		return localappop.IngressIntegrationConnectionPut
	case protectedIntegrationConnectionRemoveMethod:
		return localappop.IngressIntegrationConnectionRemove
	case protectedIntegrationPermissionSetMethod:
		return localappop.IngressIntegrationPermissionSet
	case protectedIntegrationConnectionSetupStartMethod:
		return localappop.IngressIntegrationConnectionSetupStart
	case protectedIntegrationConnectionSetupGetMethod:
		return localappop.IngressIntegrationConnectionSetupGet
	case protectedIntegrationConnectionSetupSubmitMethod:
		return localappop.IngressIntegrationConnectionSetupSubmit
	case protectedIntegrationConnectionSetupCancelMethod:
		return localappop.IngressIntegrationConnectionSetupCancel

	case protectedVisualSessionOpenMethod:
		return localappop.IngressVisualSessionOpen
	case protectedVisualSessionAppendMethod:
		return localappop.IngressVisualSessionAppend
	case protectedVisualSessionInterruptMethod:
		return localappop.IngressVisualSessionInterrupt
	case protectedVisualSessionCloseMethod:
		return localappop.IngressVisualSessionClose
	case protectedOpenVideoSessionMethod:
		return localappop.IngressVideoSessionOpen
	case protectedSubmitVideoSessionFrameMethod:
		return localappop.IngressVideoSessionFrameSubmit
	case protectedReadVideoSessionResultMethod:
		return localappop.IngressVideoSessionResultRead
	case protectedCloseVideoSessionMethod:
		return localappop.IngressVideoSessionClose
	case protectedReadLocalAppStorageJSONMethod:
		return localappop.IngressStorageJSONRead
	case protectedWriteLocalAppStorageJSONMethod:
		return localappop.IngressStorageJSONWrite
	case protectedRemoveLocalAppStorageJSONMethod:
		return localappop.IngressStorageJSONRemove
	case protectedStatLocalAppAssetMethod:
		return localappop.IngressStorageAssetStat
	case protectedRevealLocalAppAssetMethod:
		return localappop.IngressStorageAssetReveal
	case protectedListLocalAppAssetsMethod:
		return localappop.IngressStorageAssetList
	case protectedRemoveLocalAppAssetMethod:
		return localappop.IngressStorageAssetRemove
	case protectedMoveLocalAppAssetMethod:
		return localappop.IngressStorageAssetMove
	case protectedPersonaMediaStoreMethod:
		return localappop.IngressPersonaMediaStore
	case protectedPersonaMediaInspectMethod:
		return localappop.IngressPersonaMediaInspect
	case protectedPersonaMediaAccessMethod:
		return localappop.IngressPersonaMediaAccess
	case protectedPersonaReadinessMethod:
		return localappop.IngressPersonaReadiness
	case protectedAdoptLocalAppArtifactMethod:
		return localappop.IngressArtifactAdoptToStorage
	case protectedGetAppAIConfigMethod:
		return localappop.IngressAppAIConfigGet
	case protectedOverwriteAppAIConfigMethod:
		return localappop.IngressAppAIConfigOverwrite
	case protectedListAppAIConfigOptionsMethod:
		return localappop.IngressAppAIConfigOptionsList
	case protectedSeedAppAIConfigMethod:
		return localappop.IngressAppAIConfigSeedFromAccountDefault
	case protectedDeleteAppAIConfigSlotMethod:
		return localappop.IngressAppAIConfigSlotDelete
	case protectedGetRemoteAppTunnelStatusMethod:
		return localappop.IngressRemoteAppTunnelStatusGet
	case protectedRequestRemoteAppWakeMethod:
		return localappop.IngressRemoteAppWakeRequest
	case protectedExecuteLocalAppScenarioMethod:
		return localappop.IngressScenarioExecute
	case protectedSubmitScenarioJobMethod:
		return localappop.IngressScenarioJobSubmit
	case protectedGetScenarioJobMethod:
		return localappop.IngressScenarioJobGet
	case protectedCancelScenarioJobMethod:
		return localappop.IngressScenarioJobCancel
	case protectedReadLocalAppArtifactMethod:
		return localappop.IngressArtifactRead
	case protectedUploadLocalAppArtifactMethod:
		return localappop.IngressArtifactUpload
	case protectedListLocalAppVoiceAssetsMethod:
		return localappop.IngressVoiceAssetsList
	case protectedDeleteLocalAppVoiceAssetMethod:
		return localappop.IngressVoiceAssetsDelete
	case protectedAgentIntroductionGetMethod:
		return localappop.IngressAgentIntroductionGet
	case protectedCharacterSourceListMethod:
		return localappop.IngressCharacterSourceList
	case protectedCharacterSourceConnectMethod:
		return localappop.IngressCharacterSourceConnect
	case protectedAgentReferenceListMethod, protectedDesktopAgentReferenceResolveMethod:
		return localappop.IngressAgentReferenceList
	case protectedPersonalReadinessMethod:
		return localappop.IngressPersonalAgentReadiness
	case protectedPersonalPinMethod:
		return localappop.IngressPersonalAgentPin
	case protectedDisplayRequestMethod:
		return localappop.IngressAgentDisplayRequest
	case protectedDisplayReceiveMethod:
		return localappop.IngressAgentDisplayReceive
	case protectedInvokeRealmUnaryMethod:
		realmRequest, ok := request.(*runtimev1.InvokeRealmUnaryRequest)
		if !ok || realmRequest == nil {
			return localappop.IngressUnknown
		}
		switch realmRequest.GetMethodId() {
		case "WorldCoreController_listWorldCores":
			return localappop.IngressRealmWorldCoreList
		case "WorldCoreController_createWorldCore":
			return localappop.IngressRealmWorldCoreCreate
		case "WorldCoreController_getWorldCreationEligibility":
			return localappop.IngressRealmWorldCreationEligibilityGet
		case "WorldCoreController_getWorldCore":
			return localappop.IngressRealmWorldCoreGet
		case "WorldCoreController_replaceWorldCore":
			return localappop.IngressRealmWorldCoreReplace
		case "WorldCoreController_listWorldCharacters":
			return localappop.IngressRealmWorldCharacterList
		case "WorldCoreController_getWorldCharacter":
			return localappop.IngressRealmWorldCharacterGet
		case "WorldCoreController_createWorldCharacter":
			return localappop.IngressRealmWorldCharacterCreate
		case "WorldCoreController_replaceWorldCharacter":
			return localappop.IngressRealmWorldCharacterReplace
		case "WorldCoreController_listWorldEntities":
			return localappop.IngressRealmWorldEntityList
		case "WorldCoreController_getWorldEntity":
			return localappop.IngressRealmWorldEntityGet
		case "WorldCoreController_createWorldEntity":
			return localappop.IngressRealmWorldEntityCreate
		case "WorldCoreController_listWorldRelationships":
			return localappop.IngressRealmWorldRelationshipList
		case "WorldCoreController_getWorldRelationship":
			return localappop.IngressRealmWorldRelationshipGet
		case "WorldCoreController_listPersonaCharacters":
			return localappop.IngressRealmPersonaCharacterListOwned
		case "WorldCoreController_getPersonaCharacter":
			return localappop.IngressRealmPersonaCharacterGetOwned
		case "WorldCoreController_createPersonaCharacter":
			return localappop.IngressRealmPersonaCharacterCreate
		case "WorldCoreController_replacePersonaCharacter":
			return localappop.IngressRealmPersonaCharacterReplace
		case "WorldCoreController_deletePersonaCharacter":
			return localappop.IngressRealmPersonaCharacterDelete
		default:
			return localappop.IngressUnknown
		}
	case protectedOpenRealmRealtimeChannelMethod:
		return localappop.IngressRealmRealtimeChannelOpen
	case protectedListRealmChatsMethod:
		return localappop.IngressRealmChatList
	case protectedAckRealmRealtimeEventsMethod:
		return localappop.IngressRealmRealtimeEventsAck
	case protectedCloseRealmRealtimeSubscriptionMethod:
		return localappop.IngressRealmRealtimeSubscriptionClose
	case protectedCloseRealmRealtimeChannelMethod:
		return localappop.IngressRealmRealtimeChannelClose
	case protectedOpenAIRealtimeMethod:
		return localappop.IngressAIRealtimeOpen
	case protectedAppendAIRealtimeInputMethod:
		return localappop.IngressAIRealtimeInputAppend
	case protectedSubmitAIRealtimeOwnerControlMethod:
		return localappop.IngressAIRealtimeOwnerControlSubmit
	case protectedInterruptAIRealtimeOutputMethod:
		return localappop.IngressAIRealtimeOutputInterrupt
	case protectedCloseAIRealtimeMethod:
		return localappop.IngressAIRealtimeClose
	case protectedOpenAgentRealtimeMethod:
		return localappop.IngressAgentRealtimeOpen
	case protectedAppendAgentRealtimeInputMethod:
		return localappop.IngressAgentRealtimeInputAppend
	case protectedGetAgentRealtimeStatusMethod:
		return localappop.IngressAgentRealtimeStatusGet
	case protectedInterruptAgentRealtimeOutputMethod:
		return localappop.IngressAgentRealtimeOutputInterrupt
	case protectedCloseAgentRealtimeMethod:
		return localappop.IngressAgentRealtimeClose
	case protectedOpenConversationMethod:
		return localappop.IngressConversationOpen
	case protectedSendConversationTurnMethod:
		return localappop.IngressConversationTurnSend
	case protectedUploadConversationAttachmentMethod:
		return localappop.IngressConversationAttachmentUpload
	case protectedReadConversationArtifactMethod:
		return localappop.IngressConversationArtifactRead
	case protectedTranscribeConversationVoiceMethod:
		return localappop.IngressConversationVoiceTranscribe
	case protectedRenderConversationVoiceMethod:
		return localappop.IngressConversationVoiceRender
	case protectedInterruptConversationTurnMethod:
		return localappop.IngressConversationTurnInterrupt
	case protectedConversationSnapshotMethod:
		return localappop.IngressConversationSnapshotGet
	case protectedConversationMessageReadMethod:
		return localappop.IngressConversationMessageRead
	case protectedEmbodimentSnapshotMethod:
		return localappop.IngressAgentEmbodimentSnapshotGet
	case protectedGetSharedAIConfigMethod:
		return localappop.IngressAgentAIConfigGet
	case protectedOverwriteSharedAIConfigMethod:
		return localappop.IngressAgentAIConfigOverwrite
	case protectedListSharedAIConfigOptionsMethod:
		return localappop.IngressAgentAIConfigOptionsList
	case protectedAgentManagerSnapshotMethod:
		return localappop.IngressAgentManagerSnapshotGet
	case protectedAgentLifeSpaceSnapshotMethod:
		return localappop.IngressAgentLifeSpaceSnapshotGet
	case protectedAgentLifeSpaceUpdateMethod:
		return localappop.IngressAgentLifeSpaceSettingsUpdate
	case protectedAutonomySnapshotMethod:
		return localappop.IngressAgentAutonomySnapshotGet
	case protectedUpdateAutonomyMethod:
		return localappop.IngressAgentAutonomyUpdate
	case protectedConversationFollowUpMethod:
		return localappop.IngressConversationFollowUpCancel
	case protectedUpdateConversationContextMethod:
		return localappop.IngressAgentConversationContextUpdate
	case protectedPresentationSnapshotMethod:
		return localappop.IngressAgentPresentationSnapshotGet
	case protectedInspectAgentMemoryMethod:
		return localappop.IngressAgentMemoryInspect
	case protectedCorrectAgentMemoryMethod:
		return localappop.IngressAgentMemoryCorrect
	case protectedForgetAgentMemoryMethod:
		return localappop.IngressAgentMemoryForget
	case protectedSwitchAgentMemoryMethod:
		return localappop.IngressAgentMemorySwitch
	case protectedDeleteAgentMemoryMethod:
		return localappop.IngressAgentMemoryDelete
	case protectedPutAppActivityMethod:
		return localappop.IngressAppActivityPut
	case protectedListAppActivitiesMethod:
		return localappop.IngressAppActivityList
	case protectedMarkAppActivityReadMethod:
		return localappop.IngressAppActivityMarkRead
	case protectedCompleteAppActivityOpenRequest:
		return localappop.IngressAppActivityOpenRequestComplete
	case protectedResolveAppActivityOpenLaunch:
		// Desktop-Host-private resolution under the Desktop formal App
		// session's app.activity coverage; the owner rejects every other App.
		return localappop.IngressAppActivityOpen
	default:
		return localappop.IngressUnknown
	}
}

func protectedLocalAppOwnerEnabled(method string, request any, ingress localappop.Ingress) bool {
	switch method {
	case protectedAgentWorkReferenceListMethod, protectedAgentWorkStartMethod, protectedAgentWorkGetMethod, protectedAgentWorkStatusGetMethod, protectedAgentWorkToolCallsListMethod, protectedAgentWorkToolResultSubmitMethod, protectedAgentWorkCancelMethod, protectedIntegrationCatalogListMethod, protectedIntegrationConnectionListMethod, protectedIntegrationCallInvokeMethod, protectedIntegrationCallGetMethod, protectedIntegrationCallListMethod, protectedIntegrationCallCancelMethod, protectedIntegrationProviderRegisterMethod, protectedIntegrationProviderUnregisterMethod, protectedIntegrationProviderPollMethod, protectedIntegrationProviderCompleteMethod, protectedIntegrationManagementGetMethod, protectedIntegrationConnectionPutMethod, protectedIntegrationConnectionRemoveMethod, protectedIntegrationPermissionSetMethod, protectedIntegrationConnectionSetupStartMethod, protectedIntegrationConnectionSetupGetMethod, protectedIntegrationConnectionSetupSubmitMethod, protectedIntegrationConnectionSetupCancelMethod:
		return true

	case protectedVisualSessionOpenMethod, protectedVisualSessionAppendMethod, protectedVisualSessionInterruptMethod, protectedVisualSessionCloseMethod:
		return true
	case protectedOpenVideoSessionMethod, protectedSubmitVideoSessionFrameMethod, protectedReadVideoSessionResultMethod, protectedCloseVideoSessionMethod:
		return true
	case protectedReadLocalAppStorageJSONMethod, protectedWriteLocalAppStorageJSONMethod, protectedRemoveLocalAppStorageJSONMethod,
		protectedStatLocalAppAssetMethod, protectedListLocalAppAssetsMethod, protectedRemoveLocalAppAssetMethod, protectedMoveLocalAppAssetMethod, protectedRevealLocalAppAssetMethod,
		protectedPersonaMediaStoreMethod,
		protectedPersonaMediaInspectMethod,
		protectedPersonaMediaAccessMethod,
		protectedPersonaReadinessMethod,
		protectedAdoptLocalAppArtifactMethod,
		protectedGetAppAIConfigMethod, protectedOverwriteAppAIConfigMethod,
		protectedListAppAIConfigOptionsMethod, protectedSeedAppAIConfigMethod, protectedDeleteAppAIConfigSlotMethod,
		protectedGetRemoteAppTunnelStatusMethod, protectedRequestRemoteAppWakeMethod,
		protectedExecuteLocalAppScenarioMethod, protectedSubmitScenarioJobMethod, protectedGetScenarioJobMethod, protectedCancelScenarioJobMethod,
		protectedReadLocalAppArtifactMethod, protectedUploadLocalAppArtifactMethod, protectedListLocalAppVoiceAssetsMethod, protectedDeleteLocalAppVoiceAssetMethod,
		protectedAgentIntroductionGetMethod, protectedAgentReferenceListMethod, protectedPersonalReadinessMethod, protectedPersonalPinMethod, protectedDisplayRequestMethod,
		protectedCharacterSourceListMethod, protectedCharacterSourceConnectMethod,
		protectedDisplayReceiveMethod,
		protectedOpenConversationMethod, protectedSendConversationTurnMethod,
		protectedUploadConversationAttachmentMethod, protectedReadConversationArtifactMethod, protectedTranscribeConversationVoiceMethod, protectedRenderConversationVoiceMethod,
		protectedInterruptConversationTurnMethod, protectedConversationSnapshotMethod, protectedConversationMessageReadMethod,
		protectedEmbodimentSnapshotMethod,
		protectedGetSharedAIConfigMethod, protectedOverwriteSharedAIConfigMethod, protectedListSharedAIConfigOptionsMethod,
		protectedAgentManagerSnapshotMethod, protectedAgentLifeSpaceSnapshotMethod, protectedAgentLifeSpaceUpdateMethod,
		protectedAutonomySnapshotMethod, protectedUpdateAutonomyMethod, protectedUpdateConversationContextMethod,
		protectedConversationFollowUpMethod,
		protectedPresentationSnapshotMethod,
		protectedInspectAgentMemoryMethod, protectedCorrectAgentMemoryMethod, protectedForgetAgentMemoryMethod,
		protectedSwitchAgentMemoryMethod, protectedDeleteAgentMemoryMethod:
		return true
	case protectedPutAppActivityMethod, protectedListAppActivitiesMethod,
		protectedMarkAppActivityReadMethod, protectedCompleteAppActivityOpenRequest,
		protectedResolveAppActivityOpenLaunch:
		return true
	case protectedAgentSessionHandoffReceiverGetMethod, protectedAgentSessionRouteSubmitMethod, protectedAgentSessionSplitRedirectMethod,
		protectedAgentSessionSubmissionLookupMethod, protectedAgentSessionAttachmentUploadMethod, protectedAgentSessionAttachmentReadMethod,
		protectedAgentSessionGetMethod, protectedAgentSessionListMethod,
		protectedAgentSessionUpdateMethod, protectedAgentSessionDeleteMethod,
		protectedAgentSessionBrainTurnStopMethod,
		protectedAgentBodyRegisterMethod, protectedAgentBodyHeartbeatMethod, protectedAgentBodyUnregisterMethod,
		protectedAgentBodyOutboxAckMethod, protectedAgentBodySideEffectAuthorizeMethod, protectedAgentBodyProjectionReportMethod:
		return true
	case protectedListRealmChatsMethod, protectedOpenRealmRealtimeChannelMethod, protectedAckRealmRealtimeEventsMethod,
		protectedCloseRealmRealtimeSubscriptionMethod, protectedCloseRealmRealtimeChannelMethod:
		return true
	case protectedOpenAIRealtimeMethod, protectedAppendAIRealtimeInputMethod,
		protectedSubmitAIRealtimeOwnerControlMethod, protectedInterruptAIRealtimeOutputMethod,
		protectedCloseAIRealtimeMethod:
		return true
	case protectedOpenAgentRealtimeMethod, protectedAppendAgentRealtimeInputMethod,
		protectedGetAgentRealtimeStatusMethod, protectedInterruptAgentRealtimeOutputMethod,
		protectedCloseAgentRealtimeMethod:
		return true
	case protectedInvokeRealmUnaryMethod:
		realmRequest, ok := request.(*runtimev1.InvokeRealmUnaryRequest)
		if !ok || realmRequest == nil {
			return false
		}
		switch ingress {
		case localappop.IngressRealmWorldCoreList:
			return realmRequest.GetMethodId() == "WorldCoreController_listWorldCores"
		case localappop.IngressRealmWorldCoreCreate:
			return realmRequest.GetMethodId() == "WorldCoreController_createWorldCore"
		case localappop.IngressRealmWorldCreationEligibilityGet:
			return realmRequest.GetMethodId() == "WorldCoreController_getWorldCreationEligibility"
		case localappop.IngressRealmWorldCoreGet:
			return realmRequest.GetMethodId() == "WorldCoreController_getWorldCore"
		case localappop.IngressRealmWorldCoreReplace:
			return realmRequest.GetMethodId() == "WorldCoreController_replaceWorldCore"
		case localappop.IngressRealmWorldCharacterList:
			return realmRequest.GetMethodId() == "WorldCoreController_listWorldCharacters"
		case localappop.IngressRealmWorldCharacterGet:
			return realmRequest.GetMethodId() == "WorldCoreController_getWorldCharacter"
		case localappop.IngressRealmWorldCharacterCreate:
			return realmRequest.GetMethodId() == "WorldCoreController_createWorldCharacter"
		case localappop.IngressRealmWorldCharacterReplace:
			return realmRequest.GetMethodId() == "WorldCoreController_replaceWorldCharacter"
		case localappop.IngressRealmWorldEntityList:
			return realmRequest.GetMethodId() == "WorldCoreController_listWorldEntities"
		case localappop.IngressRealmWorldEntityGet:
			return realmRequest.GetMethodId() == "WorldCoreController_getWorldEntity"
		case localappop.IngressRealmWorldEntityCreate:
			return realmRequest.GetMethodId() == "WorldCoreController_createWorldEntity"
		case localappop.IngressRealmWorldRelationshipList:
			return realmRequest.GetMethodId() == "WorldCoreController_listWorldRelationships"
		case localappop.IngressRealmWorldRelationshipGet:
			return realmRequest.GetMethodId() == "WorldCoreController_getWorldRelationship"
		case localappop.IngressRealmPersonaCharacterListOwned:
			return realmRequest.GetMethodId() == "WorldCoreController_listPersonaCharacters"
		case localappop.IngressRealmPersonaCharacterGetOwned:
			return realmRequest.GetMethodId() == "WorldCoreController_getPersonaCharacter"
		case localappop.IngressRealmPersonaCharacterCreate:
			return realmRequest.GetMethodId() == "WorldCoreController_createPersonaCharacter"
		case localappop.IngressRealmPersonaCharacterReplace:
			return realmRequest.GetMethodId() == "WorldCoreController_replacePersonaCharacter"
		case localappop.IngressRealmPersonaCharacterDelete:
			return realmRequest.GetMethodId() == "WorldCoreController_deletePersonaCharacter"
		default:
			return false
		}
	default:
		return false
	}
}

func protectedLocalAppStreamIngress(method string) localappop.Ingress {
	switch method {
	case protectedUploadLocalAppArtifactStreamMethod:
		return localappop.IngressArtifactUploadStream
	case protectedReadVisualSessionEventsMethod:
		return localappop.IngressVisualSessionEventsRead
	case protectedAgentWorkEventsSubscribeMethod:
		return localappop.IngressAgentWorkEventsSubscribe

	case protectedSubscribeConversationMethod:
		return localappop.IngressConversationEventsSubscribe
	case protectedSubscribeEmbodimentEventsMethod:
		return localappop.IngressAgentEmbodimentEventsSubscribe
	case protectedStreamTextTurnMethod:
		return localappop.IngressTextTurnStream
	case protectedSubscribeScenarioJobMethod:
		return localappop.IngressScenarioJobSubscribe
	case protectedWriteLocalAppAssetMethod:
		return localappop.IngressStorageAssetWrite
	case protectedReadLocalAppAssetMethod:
		return localappop.IngressStorageAssetRead
	case protectedPresentationAssetMethod:
		return localappop.IngressAgentPresentationSnapshotGet
	case protectedCommitPresentationMethod:
		return localappop.IngressAgentPresentationCommit
	case protectedSubscribeRealmRealtimeEventsMethod:
		return localappop.IngressRealmRealtimeEventsSubscribe
	case protectedReadAIRealtimeEventsMethod:
		return localappop.IngressAIRealtimeEventsRead
	case protectedSubscribeAgentRealtimeEventsMethod:
		return localappop.IngressAgentRealtimeEventsSubscribe
	case protectedIntegrationSnapshotsMethod:
		return localappop.IngressIntegrationSnapshotsSubscribe
	case protectedSubscribeAppActivityChangesMethod:
		return localappop.IngressAppActivitySubscribe
	case protectedServeLocalAppTunnelMethod:
		return localappop.IngressRemoteAppTunnelServe
	case protectedOpenAppActivityMethod:
		return localappop.IngressAppActivityOpen
	case protectedSubscribeAppActivityOpenRequests:
		return localappop.IngressAppActivityOpenRequestSubscribe
	case protectedAgentSessionOverviewWatchMethod:
		return localappop.IngressAgentSessionOverviewWatch
	case protectedAgentSessionBrainEventsMethod:
		return localappop.IngressAgentSessionBrainEventsSubscribe
	case protectedAgentBodyOutboxSubscribeMethod:
		return localappop.IngressAgentBodyPCOutboxSubscribe
	case protectedAgentBodyStepStreamMethod:
		return localappop.IngressAgentBodyPCStepStream
	default:
		return localappop.IngressUnknown
	}
}

func protectedLocalAppStreamIngressForRequest(method string, message any) localappop.Ingress {
	if method == protectedAgentBodyOutboxSubscribeMethod {
		if req, ok := message.(*runtimev1.SubscribeBodyOutboxRequest); ok && strings.HasPrefix(strings.TrimSpace(req.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppOutboxSubscribe
		}
		return localappop.IngressAgentBodyPCOutboxSubscribe
	}
	if method == protectedAgentBodyStepStreamMethod {
		if req, ok := message.(*runtimev1.StreamLocalAgentBodyStepRequest); ok && strings.HasPrefix(strings.TrimSpace(req.GetCapabilityNamespace()), "app.") {
			return localappop.IngressAgentBodyAppStepStream
		}
		return localappop.IngressAgentBodyPCStepStream
	}
	return protectedLocalAppStreamIngress(method)
}

func protectedLocalAppRequestHasCallerAssertion(ctx context.Context, request any) bool {
	return protectedLocalAppRequestHasCallerAssertionForMethod(ctx, request, "")
}

func protectedLocalAppRequestHasCallerAssertionForMethod(ctx context.Context, request any, method string) bool {
	if protectedLocalAppMetadataHasCallerAssertion(ctx) {
		return true
	}
	message, ok := request.(proto.Message)
	// Integration's operation is a provider business name, never the protected
	// AppOperationId. Exempt only this exact typed field on its exact ingress;
	// metadata, unknown wire fields and every other authority assertion retain
	// the existing rejection path.
	if method == protectedIntegrationCallInvokeMethod {
		if invocation, matches := message.(*runtimev1.InvokeIntegrationCallRequest); matches && invocation != nil {
			business := proto.Clone(invocation).(*runtimev1.InvokeIntegrationCallRequest)
			business.Operation = ""
			message = business
		}
	}
	if method == protectedIntegrationSnapshotsMethod {
		if observation, matches := message.(*runtimev1.SubscribeIntegrationSnapshotsRequest); matches && observation != nil {
			business := proto.Clone(observation).(*runtimev1.SubscribeIntegrationSnapshotsRequest)
			business.Operation = ""
			message = business
		}
	}
	allowTextJSON := method == protectedStreamTextTurnMethod || method == protectedExecuteLocalAppScenarioMethod
	return !ok || protectedLocalAppMessageHasCallerAssertion(message.ProtoReflect(), protectedLocalAppMethodAllowsRealtimeGeneration(method), allowTextJSON, false)
}

func protectedLocalAppMetadataHasCallerAssertion(ctx context.Context) bool {
	values, _ := metadata.FromIncomingContext(ctx)
	for key := range values {
		if protectedLocalAppCallerAssertionField(key) {
			return true
		}
	}
	return false
}

// @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
func protectedLocalAppMessageHasCallerAssertion(message protoreflect.Message, allowRealtimeGeneration, allowTextJSON, businessJSON bool) bool {
	if !message.IsValid() || len(message.GetUnknown()) != 0 {
		return true
	}
	found := false
	message.Range(func(field protoreflect.FieldDescriptor, value protoreflect.Value) bool {
		if !businessJSON && (protectedLocalAppCallerAssertionFieldExceptRealtimeGeneration(string(field.Name()), allowRealtimeGeneration) ||
			protectedLocalAppCallerAssertionFieldExceptRealtimeGeneration(field.JSONName(), allowRealtimeGeneration)) {
			found = true
			return false
		}
		childJSON := businessJSON || (allowTextJSON && protectedLocalAppTextJSONField(field))
		switch {
		case field.IsList():
			if field.Message() == nil {
				break
			}
			list := value.List()
			for index := 0; index < list.Len(); index++ {
				if protectedLocalAppMessageHasCallerAssertion(list.Get(index).Message(), allowRealtimeGeneration, allowTextJSON, childJSON) {
					found = true
					return false
				}
			}
		case field.IsMap():
			value.Map().Range(func(key protoreflect.MapKey, entry protoreflect.Value) bool {
				if !childJSON && field.MapKey().Kind() == protoreflect.StringKind && protectedLocalAppCallerAssertionField(key.String()) {
					found = true
					return false
				}
				if field.MapValue().Message() != nil && protectedLocalAppMessageHasCallerAssertion(entry.Message(), allowRealtimeGeneration, allowTextJSON, childJSON) {
					found = true
					return false
				}
				return true
			})
		case field.Message() != nil:
			if protectedLocalAppMessageHasCallerAssertion(value.Message(), allowRealtimeGeneration, allowTextJSON, childJSON) {
				found = true
			}
		}
		return !found
	})
	return found
}

func protectedLocalAppTextJSONField(field protoreflect.FieldDescriptor) bool {
	switch field.ContainingMessage().FullName() {
	case "nimi.runtime.v1.ToolSpec":
		return field.Name() == "input_schema"
	case "nimi.runtime.v1.ToolResult":
		return field.Name() == "result"
	case "nimi.runtime.v1.ResponseFormat":
		return field.Name() == "json_schema"
	default:
		return false
	}
}

func protectedLocalAppCallerAssertionFieldExceptRealtimeGeneration(value string, allowRealtimeGeneration bool) bool {
	normalized := strings.NewReplacer("-", "", "_", "", ".", "").Replace(strings.ToLower(strings.TrimSpace(value)))
	return !(allowRealtimeGeneration && normalized == "generation") && protectedLocalAppCallerAssertionField(value)
}

func protectedLocalAppMethodAllowsRealtimeGeneration(method string) bool {
	switch method {
	case protectedVisualSessionAppendMethod, protectedVisualSessionInterruptMethod:
		return true
	case protectedSubmitVideoSessionFrameMethod, protectedReadVideoSessionResultMethod, protectedCloseVideoSessionMethod:
		return true
	case protectedAppendAIRealtimeInputMethod,
		protectedSubmitAIRealtimeOwnerControlMethod,
		protectedReadAIRealtimeEventsMethod,
		protectedInterruptAIRealtimeOutputMethod,
		protectedCloseAIRealtimeMethod,
		protectedAppendAgentRealtimeInputMethod,
		protectedSubscribeAgentRealtimeEventsMethod,
		protectedGetAgentRealtimeStatusMethod,
		protectedInterruptAgentRealtimeOutputMethod,
		protectedCloseAgentRealtimeMethod:
		return true
	default:
		return false
	}
}

func protectedLocalAppCallerAssertionField(value string) bool {
	normalized := strings.NewReplacer("-", "", "_", "", ".", "").Replace(strings.ToLower(strings.TrimSpace(value)))
	switch normalized {
	case "account", "accountid", "appaccessdomainid", "appoperationid", "classification", "credential",
		"declarationgeneration", "domain", "domainid", "generation", "operation", "operationid",
		"peerproof", "registeredappsubject", "registrationhandle",
		"runtimebootepoch", "session", "sessionid", "sessionproof", "snapshot", "snapshotid",
		"sourcegeneration", "subject", "subjectuserid", "trustclass":
		return true
	default:
		return false
	}
}

func protectedLocalAppUnavailable() error {
	return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
}

func protectedLocalAppConnectionFromPeer(ctx context.Context) (*protectedlocal.LocalAppConnection, error) {
	peerInfo, ok := peer.FromContext(ctx)
	if !ok || peerInfo == nil {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	authInfo, ok := peerInfo.AuthInfo.(*protectedLocalAppAuthInfo)
	if !ok || authInfo == nil || authInfo.connection == nil || !authInfo.connection.Live() {
		return nil, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH)
	}
	return authInfo.connection, nil
}

func protectedLocalAppPolicyAllows(connection *protectedlocal.LocalAppConnection, policy protectedLocalAppMethodPolicy) bool {
	if connection == nil {
		return false
	}
	switch policy.transport {
	case protectedlocal.TransportLocalAppBootstrap:
		return policy.role == protectedlocal.RoleLocalAppProcess && connection.BootstrapAllowed()
	case protectedlocal.TransportLocalAppHost:
		return policy.role == protectedlocal.RoleLocalAppSession && connection.ProtectedOperationAllowed()
	default:
		return false
	}
}

func protectedLocalAppRoleError(reason runtimev1.ReasonCode) error {
	code := codes.PermissionDenied
	if reason == runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED {
		code = codes.Unauthenticated
	}
	return grpcerr.WithReasonCode(code, reason)
}
