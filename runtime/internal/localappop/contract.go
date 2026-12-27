package localappop

import (
	"errors"
	"fmt"
	"sync"
)

var (
	ErrContractInvalid  = errors.New("canonical App operation contract is invalid")
	ErrOperationUnknown = errors.New("App operation ingress is unknown or unclassified")
)

type Operation uint8

type Ingress uint8

type AuthorityClass string

const (
	AuthorityClassUnknown   AuthorityClass = ""
	AuthorityClassBase      AuthorityClass = "base"
	AuthorityClassAppAccess AuthorityClass = "app_access"
)

type Domain string

const (
	AppOperationIDStorageAssetStat               = "runtime.app-storage.asset.stat"
	AppOperationIDStorageAssetList               = "runtime.app-storage.asset.list"
	AppOperationIDStorageAssetWrite              = "runtime.app-storage.asset.write"
	AppOperationIDStorageAssetRead               = "runtime.app-storage.asset.read"
	AppOperationIDStorageAssetRemove             = "runtime.app-storage.asset.remove"
	AppOperationIDStorageAssetMove               = "runtime.app-storage.asset.move"
	AppOperationIDStorageAssetReveal             = "runtime.app-storage.asset.reveal"
	AppOperationIDArtifactAdopt                  = "runtime.ai.artifact.adopt-to-app-storage"
	AppOperationIDPersonaListOwned               = "realm.persona-character.list-owned"
	AppOperationIDPersonaMediaStore              = "realm.persona-media.store"
	AppOperationIDPersonaMediaInspect            = "realm.persona-media.inspect"
	AppOperationIDPersonaMediaAccess             = "realm.persona-media.access"
	AppOperationIDPersonaReadiness               = "realm.persona-character.readiness"
	AppOperationIDPersonaGetOwned                = "realm.persona-character.get-owned"
	AppOperationIDPersonaCreate                  = "realm.persona-character.create"
	AppOperationIDPersonaReplace                 = "realm.persona-character.replace"
	AppOperationIDPersonaDelete                  = "realm.persona-character.delete"
	AppOperationIDRealmChatList                  = "realm.chat.list"
	AppOperationIDRealmRealtimeChannelOpen       = "realm.realtime.channel.open"
	AppOperationIDRealmRealtimeEventsSubscribe   = "realm.realtime.events.subscribe"
	AppOperationIDRealmRealtimeEventsAck         = "realm.realtime.events.ack"
	AppOperationIDRealmRealtimeSubscriptionClose = "realm.realtime.subscription.close"
	AppOperationIDRealmRealtimeChannelClose      = "realm.realtime.channel.close"
	AppOperationIDConversationAttachmentUpload   = "runtime.agent.conversation.attachment.upload"
	AppOperationIDConversationArtifactRead       = "runtime.agent.conversation.artifact.read"
	AppOperationIDConversationVoiceTranscribe    = "runtime.agent.conversation.voice.transcribe"
	AppOperationIDConversationVoiceRender        = "runtime.agent.conversation.voice.render"
	AppOperationIDAIRealtimeOpen                 = "runtime.ai.realtime.open"
	AppOperationIDVisualSessionOpen              = "runtime.ai.visual-session.open"
	AppOperationIDVisualSessionAppend            = "runtime.ai.visual-session.input.append"
	AppOperationIDVisualSessionInterrupt         = "runtime.ai.visual-session.interrupt"
	AppOperationIDVisualSessionClose             = "runtime.ai.visual-session.close"
	AppOperationIDVisualSessionEventsRead        = "runtime.ai.visual-session.events.read"
	AppOperationIDAIRealtimeInputAppend          = "runtime.ai.realtime.input.append"
	AppOperationIDAIRealtimeOwnerControlSubmit   = "runtime.ai.realtime.owner-control.submit"
	AppOperationIDAIRealtimeEventsRead           = "runtime.ai.realtime.events.read"
	AppOperationIDAIRealtimeOutputInterrupt      = "runtime.ai.realtime.output.interrupt"
	AppOperationIDAIRealtimeClose                = "runtime.ai.realtime.close"
	AppOperationIDVideoSessionOpen               = "runtime.ai.video-session.open"
	AppOperationIDVideoSessionFrameSubmit        = "runtime.ai.video-session.frame.submit"
	AppOperationIDVideoSessionResultRead         = "runtime.ai.video-session.result.read"
	AppOperationIDVideoSessionClose              = "runtime.ai.video-session.close"
	AppOperationIDAgentRealtimeOpen              = "runtime.agent.realtime.open"
	AppOperationIDAgentRealtimeInputAppend       = "runtime.agent.realtime.input.append"
	AppOperationIDAgentRealtimeEventsSubscribe   = "runtime.agent.realtime.events.subscribe"
	AppOperationIDAgentRealtimeStatusGet         = "runtime.agent.realtime.status.get"
	AppOperationIDAgentRealtimeOutputInterrupt   = "runtime.agent.realtime.output.interrupt"
	AppOperationIDAgentRealtimeClose             = "runtime.agent.realtime.close"
	AppOperationIDAgentDisplayRequest            = "runtime.agent.embodiment.request"
	AppOperationIDAgentDisplayReceive            = "runtime.agent.embodiment.receive"
	AppOperationIDAgentEmbodimentSnapshotGet     = "runtime.agent.embodiment.snapshot.get"
	AppOperationIDAgentEmbodimentEventsSubscribe = "runtime.agent.embodiment.events.subscribe"
)

// Canonical operation identifiers for the scenario-consumption operation
// family. Each literal is owned by the closed operation contract and carried
// into the exact owner handoff.
const (
	AppOperationIDTextTurnStream       = "runtime.ai.text-turn.stream"
	AppOperationIDScenarioExecute      = "runtime.ai.scenario.execute"
	AppOperationIDScenarioJobSubmit    = "runtime.ai.scenario-job.submit"
	AppOperationIDScenarioJobGet       = "runtime.ai.scenario-job.get"
	AppOperationIDScenarioJobSubscribe = "runtime.ai.scenario-job.subscribe"
	AppOperationIDScenarioJobCancel    = "runtime.ai.scenario-job.cancel"
	AppOperationIDArtifactRead         = "runtime.ai.artifact.read"
	AppOperationIDArtifactUpload       = "runtime.ai.artifact.upload"
	AppOperationIDArtifactUploadStream = "runtime.ai.artifact.upload-stream"
	AppOperationIDVoiceAssetsList      = "runtime.ai.voice-assets.list"
	AppOperationIDVoiceAssetsDelete    = "runtime.ai.voice-assets.delete"
)

// Canonical operation identifiers for the App activity family governed by the
// app.activity declaration domain.
const (
	AppOperationIDAppActivityPut                  = "runtime.app-activity.put"
	AppOperationIDAppActivityList                 = "runtime.app-activity.list"
	AppOperationIDAppActivitySubscribe            = "runtime.app-activity.subscribe"
	AppOperationIDAppActivityMarkRead             = "runtime.app-activity.mark-read"
	AppOperationIDAppActivityOpen                 = "runtime.app-activity.open"
	AppOperationIDAppActivityOpenRequestSubscribe = "runtime.app-activity.open-request.subscribe"
	AppOperationIDAppActivityOpenRequestComplete  = "runtime.app-activity.open-request.complete"
)

const (
	IngressUnknown Ingress = iota
	IngressAgentWorkReferenceList
	IngressAgentWorkStart
	IngressAgentWorkGet
	IngressAgentWorkStatusGet
	IngressAgentWorkToolCallsList
	IngressAgentWorkToolResultSubmit
	IngressAgentWorkCancel
	IngressAgentWorkEventsSubscribe
	IngressIntegrationCatalogList
	IngressIntegrationConnectionList
	IngressIntegrationCallInvoke
	IngressIntegrationSnapshotsSubscribe
	IngressIntegrationCallGet
	IngressIntegrationCallList
	IngressIntegrationCallCancel
	IngressIntegrationProviderRegister
	IngressIntegrationProviderUnregister
	IngressIntegrationProviderPoll
	IngressIntegrationProviderComplete
	IngressIntegrationManagementGet
	IngressIntegrationConnectionPut
	IngressIntegrationConnectionRemove
	IngressIntegrationPermissionSet
	IngressIntegrationConnectionSetupStart
	IngressIntegrationConnectionSetupGet
	IngressIntegrationConnectionSetupSubmit
	IngressIntegrationConnectionSetupCancel

	IngressStorageJSONRead
	IngressStorageJSONWrite
	IngressStorageJSONRemove
	IngressStorageAssetStat
	IngressStorageAssetList
	IngressStorageAssetWrite
	IngressStorageAssetRead
	IngressStorageAssetRemove
	IngressStorageAssetMove
	IngressStorageAssetReveal
	IngressArtifactAdoptToStorage
	IngressAppAIConfigGet
	IngressAppAIConfigOverwrite
	IngressAppAIConfigOptionsList
	IngressAppAIConfigSeedFromAccountDefault
	IngressAppAIConfigSlotDelete
	IngressRealmWorldCoreList
	IngressRealmWorldCoreCreate
	IngressRealmWorldCreationEligibilityGet
	IngressRealmWorldCoreGet
	IngressRealmWorldCoreReplace
	IngressRealmWorldCharacterList
	IngressRealmWorldCharacterGet
	IngressRealmWorldCharacterCreate
	IngressRealmWorldCharacterReplace
	IngressRealmWorldEntityList
	IngressRealmWorldEntityGet
	IngressRealmWorldEntityCreate
	IngressRealmWorldRelationshipList
	IngressRealmWorldRelationshipGet
	IngressRealmPersonaCharacterListOwned
	IngressRealmPersonaCharacterGetOwned
	IngressRealmPersonaCharacterCreate
	IngressRealmPersonaCharacterReplace
	IngressRealmPersonaCharacterDelete
	IngressRealmChatList
	IngressRealmRealtimeChannelOpen
	IngressRealmRealtimeEventsSubscribe
	IngressRealmRealtimeEventsAck
	IngressRealmRealtimeSubscriptionClose
	IngressRealmRealtimeChannelClose
	IngressTextTurnStream
	IngressScenarioExecute
	IngressScenarioJobSubmit
	IngressScenarioJobGet
	IngressScenarioJobSubscribe
	IngressScenarioJobCancel
	IngressArtifactRead
	IngressArtifactUpload
	IngressVoiceAssetsList
	IngressVoiceAssetsDelete
	IngressAIRealtimeOpen
	IngressAIRealtimeInputAppend
	IngressAIRealtimeOwnerControlSubmit
	IngressAIRealtimeEventsRead
	IngressAIRealtimeOutputInterrupt
	IngressAIRealtimeClose
	IngressAgentRealtimeOpen
	IngressAgentRealtimeInputAppend
	IngressAgentRealtimeEventsSubscribe
	IngressAgentRealtimeStatusGet
	IngressAgentRealtimeOutputInterrupt
	IngressAgentRealtimeClose
	IngressAgentReferenceList
	IngressCharacterSourceList
	IngressCharacterSourceConnect
	IngressAgentIntroductionGet
	IngressConversationOpen
	IngressConversationTurnSend
	IngressConversationTurnInterrupt
	IngressConversationEventsSubscribe
	IngressConversationSnapshotGet
	IngressConversationMessageRead
	IngressConversationFollowUpCancel
	IngressConversationAttachmentUpload
	IngressConversationArtifactRead
	IngressConversationVoiceTranscribe
	IngressConversationVoiceRender
	IngressAgentManagerSnapshotGet
	IngressAgentAIConfigGet
	IngressAgentAIConfigOverwrite
	IngressAgentAIConfigOptionsList
	IngressAgentAutonomySnapshotGet
	IngressAgentAutonomyUpdate
	IngressAgentConversationContextUpdate
	IngressAgentPresentationSnapshotGet
	IngressAgentPresentationCommit
	IngressAgentMemoryInspect
	IngressAgentMemoryCorrect
	IngressAgentMemoryForget
	IngressAgentMemorySwitch
	IngressAgentMemoryDelete
	IngressVideoSessionOpen
	IngressVideoSessionFrameSubmit
	IngressVideoSessionResultRead
	IngressVideoSessionClose
	IngressAgentDisplayRequest
	IngressAgentDisplayReceive
	IngressAgentEmbodimentSnapshotGet
	IngressAgentEmbodimentEventsSubscribe
	IngressAppActivityPut
	IngressAppActivityList
	IngressAppActivitySubscribe
	IngressAppActivityMarkRead
	IngressAppActivityOpen
	IngressAppActivityOpenRequestSubscribe
	IngressAppActivityOpenRequestComplete
	IngressAgentLifeSpaceSnapshotGet
	IngressAgentLifeSpaceSettingsUpdate
	IngressAgentSessionRouteSubmit
	IngressAgentSessionSplitRedirect
	IngressAgentSessionGet
	IngressAgentSessionList
	IngressAgentSessionUpdate
	IngressAgentSessionDelete
	IngressAgentSessionOverviewWatch
	IngressAgentSessionBrainEventsSubscribe
	IngressAgentSessionBrainTurnStop
	IngressAgentBodyPCRegister
	IngressAgentBodyPCHeartbeat
	IngressAgentBodyPCUnregister
	IngressAgentBodyPCOutboxSubscribe
	IngressAgentBodyPCOutboxAck
	IngressAgentBodyPCSideEffectAuthorize
	IngressAgentBodyPCStepStream
	IngressAgentBodyPCProjectionReport
	IngressAgentBodyAppRegister
	IngressAgentBodyAppHeartbeat
	IngressAgentBodyAppUnregister
	IngressAgentBodyAppOutboxSubscribe
	IngressAgentBodyAppOutboxAck
	IngressAgentBodyAppSideEffectAuthorize
	IngressAgentBodyAppStepStream
	IngressAgentBodyAppProjectionReport
	IngressRemoteAppTunnelServe
	IngressRemoteAppTunnelStatusGet
	IngressRemoteAppWakeRequest
	IngressVisualSessionOpen
	IngressVisualSessionAppend
	IngressVisualSessionInterrupt
	IngressVisualSessionClose
	IngressVisualSessionEventsRead
	IngressArtifactUploadStream
	IngressAgentSessionHandoffReceiverGet
	IngressPersonaMediaStore
	IngressPersonaMediaInspect
	IngressPersonaMediaAccess
	IngressPersonaReadiness
	IngressPersonalAgentReadiness
	IngressPersonalAgentPin
	IngressAgentSessionSubmissionLookup
	IngressAgentSessionAttachmentUpload
	IngressAgentSessionAttachmentRead
	IngressAgentBodyPCAttachmentRead
)

const (
	OperationUnknown Operation = iota
	OperationAgentWorkReferenceList
	OperationAgentWorkStart
	OperationAgentWorkGet
	OperationAgentWorkStatusGet
	OperationAgentWorkToolCallsList
	OperationAgentWorkToolResultSubmit
	OperationAgentWorkCancel
	OperationAgentWorkEventsSubscribe
	OperationIntegrationCatalogList
	OperationIntegrationConnectionList
	OperationIntegrationCallInvoke
	OperationIntegrationSnapshotsSubscribe
	OperationIntegrationCallGet
	OperationIntegrationCallList
	OperationIntegrationCallCancel
	OperationIntegrationProviderRegister
	OperationIntegrationProviderUnregister
	OperationIntegrationProviderPoll
	OperationIntegrationProviderComplete
	OperationIntegrationManagementGet
	OperationIntegrationConnectionPut
	OperationIntegrationConnectionRemove
	OperationIntegrationPermissionSet
	OperationIntegrationConnectionSetupStart
	OperationIntegrationConnectionSetupGet
	OperationIntegrationConnectionSetupSubmit
	OperationIntegrationConnectionSetupCancel

	OperationStorageJSONRead
	OperationStorageJSONWrite
	OperationStorageJSONRemove
	OperationStorageAssetStat
	OperationStorageAssetList
	OperationStorageAssetWrite
	OperationStorageAssetRead
	OperationStorageAssetRemove
	OperationStorageAssetMove
	OperationStorageAssetReveal
	OperationArtifactAdoptToStorage
	OperationAppAIConfigGet
	OperationAppAIConfigOverwrite
	OperationAppAIConfigOptionsList
	OperationAppAIConfigSeedFromAccountDefault
	OperationAppAIConfigSlotDelete
	OperationRealmWorldCoreList
	OperationRealmWorldCoreCreate
	OperationRealmWorldCreationEligibilityGet
	OperationRealmWorldCoreGet
	OperationRealmWorldCoreReplace
	OperationRealmWorldCharacterList
	OperationRealmWorldCharacterGet
	OperationRealmWorldCharacterCreate
	OperationRealmWorldCharacterReplace
	OperationRealmWorldEntityList
	OperationRealmWorldEntityGet
	OperationRealmWorldEntityCreate
	OperationRealmWorldRelationshipList
	OperationRealmWorldRelationshipGet
	OperationRealmPersonaCharacterListOwned
	OperationRealmPersonaCharacterGetOwned
	OperationRealmPersonaCharacterCreate
	OperationRealmPersonaCharacterReplace
	OperationRealmPersonaCharacterDelete
	OperationRealmChatList
	OperationRealmRealtimeChannelOpen
	OperationRealmRealtimeEventsSubscribe
	OperationRealmRealtimeEventsAck
	OperationRealmRealtimeSubscriptionClose
	OperationRealmRealtimeChannelClose
	OperationTextTurnStream
	OperationScenarioExecute
	OperationScenarioJobSubmit
	OperationScenarioJobGet
	OperationScenarioJobSubscribe
	OperationScenarioJobCancel
	OperationArtifactRead
	OperationArtifactUpload
	OperationVoiceAssetsList
	OperationVoiceAssetsDelete
	OperationAIRealtimeOpen
	OperationAIRealtimeInputAppend
	OperationAIRealtimeOwnerControlSubmit
	OperationAIRealtimeEventsRead
	OperationAIRealtimeOutputInterrupt
	OperationAIRealtimeClose
	OperationAgentRealtimeOpen
	OperationAgentRealtimeInputAppend
	OperationAgentRealtimeEventsSubscribe
	OperationAgentRealtimeStatusGet
	OperationAgentRealtimeOutputInterrupt
	OperationAgentRealtimeClose
	OperationAgentReferenceList
	OperationCharacterSourceList
	OperationCharacterSourceConnect
	OperationAgentIntroductionGet
	OperationConversationOpen
	OperationConversationTurnSend
	OperationConversationTurnInterrupt
	OperationConversationEventsSubscribe
	OperationConversationSnapshotGet
	OperationConversationMessageRead
	OperationConversationFollowUpCancel
	OperationConversationAttachmentUpload
	OperationConversationArtifactRead
	OperationConversationVoiceTranscribe
	OperationConversationVoiceRender
	OperationAgentManagerSnapshotGet
	OperationAgentAIConfigGet
	OperationAgentAIConfigOverwrite
	OperationAgentAIConfigOptionsList
	OperationAgentAutonomySnapshotGet
	OperationAgentAutonomyUpdate
	OperationAgentConversationContextUpdate
	OperationAgentPresentationSnapshotGet
	OperationAgentPresentationCommit
	OperationAgentMemoryInspect
	OperationAgentMemoryCorrect
	OperationAgentMemoryForget
	OperationAgentMemorySwitch
	OperationAgentMemoryDelete
	OperationVideoSessionOpen
	OperationVideoSessionFrameSubmit
	OperationVideoSessionResultRead
	OperationVideoSessionClose
	OperationAgentDisplayRequest
	OperationAgentDisplayReceive
	OperationAgentEmbodimentSnapshotGet
	OperationAgentEmbodimentEventsSubscribe
	OperationAppActivityPut
	OperationAppActivityList
	OperationAppActivitySubscribe
	OperationAppActivityMarkRead
	OperationAppActivityOpen
	OperationAppActivityOpenRequestSubscribe
	OperationAppActivityOpenRequestComplete
	OperationAgentLifeSpaceSnapshotGet
	OperationAgentLifeSpaceSettingsUpdate
	OperationAgentSessionRouteSubmit
	OperationAgentSessionSplitRedirect
	OperationAgentSessionGet
	OperationAgentSessionList
	OperationAgentSessionUpdate
	OperationAgentSessionDelete
	OperationAgentSessionOverviewWatch
	OperationAgentSessionBrainEventsSubscribe
	OperationAgentSessionBrainTurnStop
	OperationAgentBodyPCRegister
	OperationAgentBodyPCHeartbeat
	OperationAgentBodyPCUnregister
	OperationAgentBodyPCOutboxSubscribe
	OperationAgentBodyPCOutboxAck
	OperationAgentBodyPCSideEffectAuthorize
	OperationAgentBodyPCStepStream
	OperationAgentBodyPCProjectionReport
	OperationAgentBodyAppRegister
	OperationAgentBodyAppHeartbeat
	OperationAgentBodyAppUnregister
	OperationAgentBodyAppOutboxSubscribe
	OperationAgentBodyAppOutboxAck
	OperationAgentBodyAppSideEffectAuthorize
	OperationAgentBodyAppStepStream
	OperationAgentBodyAppProjectionReport
	OperationRemoteAppTunnelServe
	OperationRemoteAppTunnelStatusGet
	OperationRemoteAppWakeRequest
	OperationVisualSessionOpen
	OperationVisualSessionAppend
	OperationVisualSessionInterrupt
	OperationVisualSessionClose
	OperationVisualSessionEventsRead
	OperationArtifactUploadStream
	OperationAgentSessionHandoffReceiverGet
	OperationPersonaMediaStore
	OperationPersonaMediaInspect
	OperationPersonaMediaAccess
	OperationPersonaReadiness
	OperationPersonalAgentReadiness
	OperationPersonalAgentPin
	OperationAgentSessionSubmissionLookup
	OperationAgentSessionAttachmentUpload
	OperationAgentSessionAttachmentRead
	OperationAgentBodyPCAttachmentRead
)

const (
	AppOperationIDAgentWorkReferenceList           = "runtime.agent.work.reference.list"
	AppOperationIDAgentWorkStart                   = "runtime.agent.work.start"
	AppOperationIDAgentWorkGet                     = "runtime.agent.work.get"
	AppOperationIDAgentWorkStatusGet               = "runtime.agent.work.status.get"
	AppOperationIDAgentWorkToolCallsList           = "runtime.agent.work.tool-calls.list"
	AppOperationIDAgentWorkToolResultSubmit        = "runtime.agent.work.tool-result.submit"
	AppOperationIDAgentWorkCancel                  = "runtime.agent.work.cancel"
	AppOperationIDAgentWorkEventsSubscribe         = "runtime.agent.work.events.subscribe"
	AppOperationIDIntegrationCatalogList           = "runtime.integration.catalog.list"
	AppOperationIDIntegrationConnectionList        = "runtime.integration.connection.list"
	AppOperationIDIntegrationCallInvoke            = "runtime.integration.call.invoke"
	AppOperationIDIntegrationSnapshotsSubscribe    = "runtime.integration.snapshots.subscribe"
	AppOperationIDIntegrationCallGet               = "runtime.integration.call.get"
	AppOperationIDIntegrationCallList              = "runtime.integration.call.list"
	AppOperationIDIntegrationCallCancel            = "runtime.integration.call.cancel"
	AppOperationIDIntegrationProviderRegister      = "runtime.integration.provider.register"
	AppOperationIDIntegrationProviderUnregister    = "runtime.integration.provider.unregister"
	AppOperationIDIntegrationProviderPoll          = "runtime.integration.provider.poll"
	AppOperationIDIntegrationProviderComplete      = "runtime.integration.provider.complete"
	AppOperationIDIntegrationManagementGet         = "runtime.integration.management.get"
	AppOperationIDIntegrationConnectionPut         = "runtime.integration.connection.put"
	AppOperationIDIntegrationConnectionRemove      = "runtime.integration.connection.remove"
	AppOperationIDIntegrationPermissionSet         = "runtime.integration.permission.set"
	AppOperationIDIntegrationConnectionSetupStart  = "runtime.integration.connection.setup.start"
	AppOperationIDIntegrationConnectionSetupGet    = "runtime.integration.connection.setup.get"
	AppOperationIDIntegrationConnectionSetupSubmit = "runtime.integration.connection.setup.submit"
	AppOperationIDIntegrationConnectionSetupCancel = "runtime.integration.connection.setup.cancel"
	AppOperationIDAgentSessionHandoffReceiverGet   = "runtime.agent.session.handoff-receiver.get"
	AppOperationIDAgentSessionRouteSubmit          = "runtime.agent.session.route-submit"
	AppOperationIDAgentSessionSplitRedirect        = "runtime.agent.session.split-redirect"
	AppOperationIDAgentSessionSubmissionLookup     = "runtime.agent.session.submission.lookup"
	AppOperationIDAgentSessionAttachmentUpload     = "runtime.agent.session.attachment.upload"
	AppOperationIDAgentSessionAttachmentRead       = "runtime.agent.session.attachment.read"
	AppOperationIDAgentBodyPCAttachmentRead        = "runtime.agent.body.pc.attachment.read"
	AppOperationIDAgentSessionGet                  = "runtime.agent.session.get"
	AppOperationIDAgentSessionList                 = "runtime.agent.session.list"
	AppOperationIDAgentSessionUpdate               = "runtime.agent.session.update"
	AppOperationIDAgentSessionDelete               = "runtime.agent.session.delete"
	AppOperationIDAgentSessionOverviewWatch        = "runtime.agent.session.overview.watch"
	AppOperationIDAgentSessionBrainEventsSubscribe = "runtime.agent.session.brain-events.subscribe"
	AppOperationIDAgentSessionBrainTurnStop        = "runtime.agent.session.brain-turn.stop"
	AppOperationIDAgentBodyPCRegister              = "runtime.agent.body.pc.register"
	AppOperationIDAgentBodyPCHeartbeat             = "runtime.agent.body.pc.heartbeat"
	AppOperationIDAgentBodyPCUnregister            = "runtime.agent.body.pc.unregister"
	AppOperationIDAgentBodyPCOutboxSubscribe       = "runtime.agent.body.pc.outbox.subscribe"
	AppOperationIDAgentBodyPCOutboxAck             = "runtime.agent.body.pc.outbox.ack"
	AppOperationIDAgentBodyPCSideEffectAuthorize   = "runtime.agent.body.pc.side-effect.authorize"
	AppOperationIDAgentBodyPCStepStream            = "runtime.agent.body.pc.step.stream"
	AppOperationIDAgentBodyPCProjectionReport      = "runtime.agent.body.pc.projection.report"
	AppOperationIDAgentBodyAppRegister             = "runtime.agent.body.app.register"
	AppOperationIDAgentBodyAppHeartbeat            = "runtime.agent.body.app.heartbeat"
	AppOperationIDAgentBodyAppUnregister           = "runtime.agent.body.app.unregister"
	AppOperationIDAgentBodyAppOutboxSubscribe      = "runtime.agent.body.app.outbox.subscribe"
	AppOperationIDAgentBodyAppOutboxAck            = "runtime.agent.body.app.outbox.ack"
	AppOperationIDAgentBodyAppSideEffectAuthorize  = "runtime.agent.body.app.side-effect.authorize"
	AppOperationIDAgentBodyAppStepStream           = "runtime.agent.body.app.step.stream"
	AppOperationIDAgentBodyAppProjectionReport     = "runtime.agent.body.app.projection.report"
	AppOperationIDRemoteAppTunnelServe             = "runtime.remote-access.tunnel.serve"
	AppOperationIDRemoteAppTunnelStatusGet         = "runtime.remote-access.tunnel.status.get"
	AppOperationIDRemoteAppWakeRequest             = "runtime.remote-access.tunnel.wake.request"
)

type contractRow struct {
	ingress   Ingress
	operation Operation
	id        string
	class     AuthorityClass
	domain    Domain
}

// @nimi-authority: definition.nimi.platform.core-protocol.app-operation-contract
// @nimi-authority: rule.nimi.platform.core-protocol.p-proto-021
// @nimi-authority: rule.nimi.runtime.security-core.r087
// canonicalAppOperationContract is the sole Runtime operation-ID and
// classification map. AppOperationIds intentionally occur nowhere else.
var canonicalAppOperationContract = [...]contractRow{
	{IngressAgentWorkReferenceList, OperationAgentWorkReferenceList, AppOperationIDAgentWorkReferenceList, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkStart, OperationAgentWorkStart, AppOperationIDAgentWorkStart, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkGet, OperationAgentWorkGet, AppOperationIDAgentWorkGet, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkStatusGet, OperationAgentWorkStatusGet, AppOperationIDAgentWorkStatusGet, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkToolCallsList, OperationAgentWorkToolCallsList, AppOperationIDAgentWorkToolCallsList, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkToolResultSubmit, OperationAgentWorkToolResultSubmit, AppOperationIDAgentWorkToolResultSubmit, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkCancel, OperationAgentWorkCancel, AppOperationIDAgentWorkCancel, AuthorityClassAppAccess, "agent.work"},
	{IngressAgentWorkEventsSubscribe, OperationAgentWorkEventsSubscribe, AppOperationIDAgentWorkEventsSubscribe, AuthorityClassAppAccess, "agent.work"},
	{IngressIntegrationCatalogList, OperationIntegrationCatalogList, AppOperationIDIntegrationCatalogList, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationConnectionList, OperationIntegrationConnectionList, AppOperationIDIntegrationConnectionList, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationCallInvoke, OperationIntegrationCallInvoke, AppOperationIDIntegrationCallInvoke, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationSnapshotsSubscribe, OperationIntegrationSnapshotsSubscribe, AppOperationIDIntegrationSnapshotsSubscribe, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationCallGet, OperationIntegrationCallGet, AppOperationIDIntegrationCallGet, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationCallList, OperationIntegrationCallList, AppOperationIDIntegrationCallList, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationCallCancel, OperationIntegrationCallCancel, AppOperationIDIntegrationCallCancel, AuthorityClassAppAccess, "integration.consume"},
	{IngressIntegrationProviderRegister, OperationIntegrationProviderRegister, AppOperationIDIntegrationProviderRegister, AuthorityClassAppAccess, "integration.provide"},
	{IngressIntegrationProviderUnregister, OperationIntegrationProviderUnregister, AppOperationIDIntegrationProviderUnregister, AuthorityClassAppAccess, "integration.provide"},
	{IngressIntegrationProviderPoll, OperationIntegrationProviderPoll, AppOperationIDIntegrationProviderPoll, AuthorityClassAppAccess, "integration.provide"},
	{IngressIntegrationProviderComplete, OperationIntegrationProviderComplete, AppOperationIDIntegrationProviderComplete, AuthorityClassAppAccess, "integration.provide"},
	{IngressIntegrationManagementGet, OperationIntegrationManagementGet, AppOperationIDIntegrationManagementGet, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationConnectionPut, OperationIntegrationConnectionPut, AppOperationIDIntegrationConnectionPut, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationConnectionRemove, OperationIntegrationConnectionRemove, AppOperationIDIntegrationConnectionRemove, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationPermissionSet, OperationIntegrationPermissionSet, AppOperationIDIntegrationPermissionSet, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationConnectionSetupStart, OperationIntegrationConnectionSetupStart, AppOperationIDIntegrationConnectionSetupStart, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationConnectionSetupGet, OperationIntegrationConnectionSetupGet, AppOperationIDIntegrationConnectionSetupGet, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationConnectionSetupSubmit, OperationIntegrationConnectionSetupSubmit, AppOperationIDIntegrationConnectionSetupSubmit, AuthorityClassAppAccess, "integration.manage"},
	{IngressIntegrationConnectionSetupCancel, OperationIntegrationConnectionSetupCancel, AppOperationIDIntegrationConnectionSetupCancel, AuthorityClassAppAccess, "integration.manage"},

	{IngressStorageJSONRead, OperationStorageJSONRead, "runtime.app-storage.json.read", AuthorityClassBase, ""},
	{IngressStorageJSONWrite, OperationStorageJSONWrite, "runtime.app-storage.json.write", AuthorityClassBase, ""},
	{IngressStorageJSONRemove, OperationStorageJSONRemove, "runtime.app-storage.json.remove", AuthorityClassBase, ""},
	{IngressStorageAssetStat, OperationStorageAssetStat, AppOperationIDStorageAssetStat, AuthorityClassBase, ""},
	{IngressStorageAssetList, OperationStorageAssetList, AppOperationIDStorageAssetList, AuthorityClassBase, ""},
	{IngressStorageAssetWrite, OperationStorageAssetWrite, AppOperationIDStorageAssetWrite, AuthorityClassBase, ""},
	{IngressStorageAssetRead, OperationStorageAssetRead, AppOperationIDStorageAssetRead, AuthorityClassBase, ""},
	{IngressStorageAssetRemove, OperationStorageAssetRemove, AppOperationIDStorageAssetRemove, AuthorityClassBase, ""},
	{IngressStorageAssetMove, OperationStorageAssetMove, AppOperationIDStorageAssetMove, AuthorityClassBase, ""},
	{IngressStorageAssetReveal, OperationStorageAssetReveal, AppOperationIDStorageAssetReveal, AuthorityClassBase, ""},
	{IngressArtifactAdoptToStorage, OperationArtifactAdoptToStorage, AppOperationIDArtifactAdopt, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAppAIConfigGet, OperationAppAIConfigGet, "runtime.ai.app-config.get", AuthorityClassAppAccess, "runtime.consume"},
	{IngressAppAIConfigOverwrite, OperationAppAIConfigOverwrite, "runtime.ai.app-config.overwrite", AuthorityClassAppAccess, "runtime.consume"},
	{IngressAppAIConfigOptionsList, OperationAppAIConfigOptionsList, "runtime.ai.app-config.options.list", AuthorityClassAppAccess, "runtime.consume"},
	{IngressAppAIConfigSeedFromAccountDefault, OperationAppAIConfigSeedFromAccountDefault, "runtime.ai.app-config.seed-from-account-default", AuthorityClassAppAccess, "runtime.consume"},
	{IngressAppAIConfigSlotDelete, OperationAppAIConfigSlotDelete, "runtime.ai.app-config.slot.delete", AuthorityClassAppAccess, "runtime.consume"},
	{IngressRealmWorldCoreList, OperationRealmWorldCoreList, "realm.world-core.list", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCoreCreate, OperationRealmWorldCoreCreate, "realm.world-core.create", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCreationEligibilityGet, OperationRealmWorldCreationEligibilityGet, "realm.world-core.creation-eligibility.get", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCoreGet, OperationRealmWorldCoreGet, "realm.world-core.get", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCoreReplace, OperationRealmWorldCoreReplace, "realm.world-core.replace", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCharacterList, OperationRealmWorldCharacterList, "realm.world-character.list", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCharacterGet, OperationRealmWorldCharacterGet, "realm.world-character.get", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCharacterCreate, OperationRealmWorldCharacterCreate, "realm.world-character.create", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldCharacterReplace, OperationRealmWorldCharacterReplace, "realm.world-character.replace", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldEntityList, OperationRealmWorldEntityList, "realm.world-entity.list", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldEntityGet, OperationRealmWorldEntityGet, "realm.world-entity.get", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldEntityCreate, OperationRealmWorldEntityCreate, "realm.world-entity.create", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldRelationshipList, OperationRealmWorldRelationshipList, "realm.world-relationship.list", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmWorldRelationshipGet, OperationRealmWorldRelationshipGet, "realm.world-relationship.get", AuthorityClassAppAccess, "realm.data"},
	{IngressRealmPersonaCharacterListOwned, OperationRealmPersonaCharacterListOwned, AppOperationIDPersonaListOwned, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmPersonaCharacterGetOwned, OperationRealmPersonaCharacterGetOwned, AppOperationIDPersonaGetOwned, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmPersonaCharacterCreate, OperationRealmPersonaCharacterCreate, AppOperationIDPersonaCreate, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmPersonaCharacterReplace, OperationRealmPersonaCharacterReplace, AppOperationIDPersonaReplace, AuthorityClassAppAccess, "realm.data"},
	{IngressPersonaMediaStore, OperationPersonaMediaStore, AppOperationIDPersonaMediaStore, AuthorityClassAppAccess, "realm.data"},
	{IngressPersonaMediaInspect, OperationPersonaMediaInspect, AppOperationIDPersonaMediaInspect, AuthorityClassAppAccess, "realm.data"},
	{IngressPersonaMediaAccess, OperationPersonaMediaAccess, AppOperationIDPersonaMediaAccess, AuthorityClassAppAccess, "realm.data"},
	{IngressPersonaReadiness, OperationPersonaReadiness, AppOperationIDPersonaReadiness, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmPersonaCharacterDelete, OperationRealmPersonaCharacterDelete, AppOperationIDPersonaDelete, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmChatList, OperationRealmChatList, AppOperationIDRealmChatList, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmRealtimeChannelOpen, OperationRealmRealtimeChannelOpen, AppOperationIDRealmRealtimeChannelOpen, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmRealtimeEventsSubscribe, OperationRealmRealtimeEventsSubscribe, AppOperationIDRealmRealtimeEventsSubscribe, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmRealtimeEventsAck, OperationRealmRealtimeEventsAck, AppOperationIDRealmRealtimeEventsAck, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmRealtimeSubscriptionClose, OperationRealmRealtimeSubscriptionClose, AppOperationIDRealmRealtimeSubscriptionClose, AuthorityClassAppAccess, "realm.data"},
	{IngressRealmRealtimeChannelClose, OperationRealmRealtimeChannelClose, AppOperationIDRealmRealtimeChannelClose, AuthorityClassAppAccess, "realm.data"},
	{IngressTextTurnStream, OperationTextTurnStream, AppOperationIDTextTurnStream, AuthorityClassAppAccess, "runtime.consume"},
	{IngressScenarioExecute, OperationScenarioExecute, AppOperationIDScenarioExecute, AuthorityClassAppAccess, "runtime.consume"},
	{IngressScenarioJobSubmit, OperationScenarioJobSubmit, AppOperationIDScenarioJobSubmit, AuthorityClassAppAccess, "runtime.consume"},
	{IngressScenarioJobGet, OperationScenarioJobGet, AppOperationIDScenarioJobGet, AuthorityClassAppAccess, "runtime.consume"},
	{IngressScenarioJobSubscribe, OperationScenarioJobSubscribe, AppOperationIDScenarioJobSubscribe, AuthorityClassAppAccess, "runtime.consume"},
	{IngressScenarioJobCancel, OperationScenarioJobCancel, AppOperationIDScenarioJobCancel, AuthorityClassAppAccess, "runtime.consume"},
	{IngressArtifactRead, OperationArtifactRead, AppOperationIDArtifactRead, AuthorityClassAppAccess, "runtime.consume"},
	{IngressArtifactUpload, OperationArtifactUpload, AppOperationIDArtifactUpload, AuthorityClassAppAccess, "runtime.consume"},
	{IngressArtifactUploadStream, OperationArtifactUploadStream, AppOperationIDArtifactUploadStream, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVoiceAssetsList, OperationVoiceAssetsList, AppOperationIDVoiceAssetsList, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVoiceAssetsDelete, OperationVoiceAssetsDelete, AppOperationIDVoiceAssetsDelete, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAIRealtimeOpen, OperationAIRealtimeOpen, AppOperationIDAIRealtimeOpen, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAIRealtimeInputAppend, OperationAIRealtimeInputAppend, AppOperationIDAIRealtimeInputAppend, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAIRealtimeOwnerControlSubmit, OperationAIRealtimeOwnerControlSubmit, AppOperationIDAIRealtimeOwnerControlSubmit, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAIRealtimeEventsRead, OperationAIRealtimeEventsRead, AppOperationIDAIRealtimeEventsRead, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAIRealtimeOutputInterrupt, OperationAIRealtimeOutputInterrupt, AppOperationIDAIRealtimeOutputInterrupt, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAIRealtimeClose, OperationAIRealtimeClose, AppOperationIDAIRealtimeClose, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVideoSessionOpen, OperationVideoSessionOpen, AppOperationIDVideoSessionOpen, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVisualSessionOpen, OperationVisualSessionOpen, AppOperationIDVisualSessionOpen, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVisualSessionAppend, OperationVisualSessionAppend, AppOperationIDVisualSessionAppend, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVisualSessionInterrupt, OperationVisualSessionInterrupt, AppOperationIDVisualSessionInterrupt, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVisualSessionClose, OperationVisualSessionClose, AppOperationIDVisualSessionClose, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVisualSessionEventsRead, OperationVisualSessionEventsRead, AppOperationIDVisualSessionEventsRead, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVideoSessionFrameSubmit, OperationVideoSessionFrameSubmit, AppOperationIDVideoSessionFrameSubmit, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVideoSessionResultRead, OperationVideoSessionResultRead, AppOperationIDVideoSessionResultRead, AuthorityClassAppAccess, "runtime.consume"},
	{IngressVideoSessionClose, OperationVideoSessionClose, AppOperationIDVideoSessionClose, AuthorityClassAppAccess, "runtime.consume"},
	{IngressAgentRealtimeOpen, OperationAgentRealtimeOpen, AppOperationIDAgentRealtimeOpen, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentRealtimeInputAppend, OperationAgentRealtimeInputAppend, AppOperationIDAgentRealtimeInputAppend, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentRealtimeEventsSubscribe, OperationAgentRealtimeEventsSubscribe, AppOperationIDAgentRealtimeEventsSubscribe, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentRealtimeStatusGet, OperationAgentRealtimeStatusGet, AppOperationIDAgentRealtimeStatusGet, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentRealtimeOutputInterrupt, OperationAgentRealtimeOutputInterrupt, AppOperationIDAgentRealtimeOutputInterrupt, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentRealtimeClose, OperationAgentRealtimeClose, AppOperationIDAgentRealtimeClose, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentIntroductionGet, OperationAgentIntroductionGet, "runtime.agent.introduction.get", AuthorityClassAppAccess, "agent.local"},
	{IngressAgentReferenceList, OperationAgentReferenceList, "runtime.agent.reference.list", AuthorityClassAppAccess, "agent.local"},
	{IngressPersonalAgentReadiness, OperationPersonalAgentReadiness, "runtime.agent.personal.readiness.get", AuthorityClassAppAccess, "agent.local"},
	{IngressPersonalAgentPin, OperationPersonalAgentPin, "runtime.agent.personal.pin.set", AuthorityClassAppAccess, "agent.local"},
	{IngressCharacterSourceList, OperationCharacterSourceList, "runtime.agent.character-source.list", AuthorityClassAppAccess, "agent.acquire"},
	{IngressCharacterSourceConnect, OperationCharacterSourceConnect, "runtime.agent.character-source.connect", AuthorityClassAppAccess, "agent.acquire"},
	{IngressConversationOpen, OperationConversationOpen, "runtime.agent.conversation.open", AuthorityClassAppAccess, "agent.local"},
	{IngressConversationTurnSend, OperationConversationTurnSend, "runtime.agent.conversation.turn.send", AuthorityClassAppAccess, "agent.local"},
	{IngressConversationTurnInterrupt, OperationConversationTurnInterrupt, "runtime.agent.conversation.turn.interrupt", AuthorityClassAppAccess, "agent.local"},
	{IngressConversationEventsSubscribe, OperationConversationEventsSubscribe, "runtime.agent.conversation.events.subscribe", AuthorityClassAppAccess, "agent.local"},
	{IngressConversationSnapshotGet, OperationConversationSnapshotGet, "runtime.agent.conversation.snapshot.get", AuthorityClassAppAccess, "agent.local"},
	{IngressConversationMessageRead, OperationConversationMessageRead, "runtime.agent.conversation.message.read", AuthorityClassAppAccess, "agent.local"},
	{IngressConversationFollowUpCancel, OperationConversationFollowUpCancel, "runtime.agent.conversation.follow-up.cancel", AuthorityClassAppAccess, "agent.local"},

	{IngressConversationAttachmentUpload, OperationConversationAttachmentUpload, AppOperationIDConversationAttachmentUpload, AuthorityClassAppAccess, "agent.local"},
	{IngressConversationArtifactRead, OperationConversationArtifactRead, AppOperationIDConversationArtifactRead, AuthorityClassAppAccess, "agent.local"},
	{IngressConversationVoiceTranscribe, OperationConversationVoiceTranscribe, AppOperationIDConversationVoiceTranscribe, AuthorityClassAppAccess, "agent.local"},
	{IngressConversationVoiceRender, OperationConversationVoiceRender, AppOperationIDConversationVoiceRender, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentDisplayRequest, OperationAgentDisplayRequest, AppOperationIDAgentDisplayRequest, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentDisplayReceive, OperationAgentDisplayReceive, AppOperationIDAgentDisplayReceive, AuthorityClassAppAccess, "agent.embodiment"},
	{IngressAgentEmbodimentSnapshotGet, OperationAgentEmbodimentSnapshotGet, AppOperationIDAgentEmbodimentSnapshotGet, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentEmbodimentEventsSubscribe, OperationAgentEmbodimentEventsSubscribe, AppOperationIDAgentEmbodimentEventsSubscribe, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentManagerSnapshotGet, OperationAgentManagerSnapshotGet, "runtime.agent.manager.snapshot.get", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentAIConfigGet, OperationAgentAIConfigGet, "runtime.agent.ai-config.get", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentAIConfigOverwrite, OperationAgentAIConfigOverwrite, "runtime.agent.ai-config.overwrite", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentAIConfigOptionsList, OperationAgentAIConfigOptionsList, "runtime.agent.ai-config.options.list", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentAutonomySnapshotGet, OperationAgentAutonomySnapshotGet, "runtime.agent.autonomy.snapshot.get", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentAutonomyUpdate, OperationAgentAutonomyUpdate, "runtime.agent.autonomy.update", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentConversationContextUpdate, OperationAgentConversationContextUpdate, "runtime.agent.conversation-context.update", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentPresentationSnapshotGet, OperationAgentPresentationSnapshotGet, "runtime.agent.presentation.snapshot.get", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentPresentationCommit, OperationAgentPresentationCommit, "runtime.agent.presentation.commit", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentMemoryInspect, OperationAgentMemoryInspect, "runtime.agent.memory.inspect", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentMemoryCorrect, OperationAgentMemoryCorrect, "runtime.agent.memory.correct", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentMemoryForget, OperationAgentMemoryForget, "runtime.agent.memory.forget", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentMemorySwitch, OperationAgentMemorySwitch, "runtime.agent.memory.switch", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentMemoryDelete, OperationAgentMemoryDelete, "runtime.agent.memory.delete", AuthorityClassAppAccess, "agent.configure"},
	{IngressAgentLifeSpaceSnapshotGet, OperationAgentLifeSpaceSnapshotGet, "runtime.agent.life.snapshot.get", AuthorityClassAppAccess, "agent.life.read"},
	{IngressAgentLifeSpaceSettingsUpdate, OperationAgentLifeSpaceSettingsUpdate, "runtime.agent.life.settings.update", AuthorityClassAppAccess, "agent.life.manage"},
	{IngressAppActivityPut, OperationAppActivityPut, AppOperationIDAppActivityPut, AuthorityClassAppAccess, "app.activity"},
	{IngressAppActivityList, OperationAppActivityList, AppOperationIDAppActivityList, AuthorityClassAppAccess, "app.activity"},
	{IngressAppActivitySubscribe, OperationAppActivitySubscribe, AppOperationIDAppActivitySubscribe, AuthorityClassAppAccess, "app.activity"},
	{IngressAppActivityMarkRead, OperationAppActivityMarkRead, AppOperationIDAppActivityMarkRead, AuthorityClassAppAccess, "app.activity"},
	{IngressAppActivityOpen, OperationAppActivityOpen, AppOperationIDAppActivityOpen, AuthorityClassAppAccess, "app.activity"},
	{IngressAppActivityOpenRequestSubscribe, OperationAppActivityOpenRequestSubscribe, AppOperationIDAppActivityOpenRequestSubscribe, AuthorityClassAppAccess, "app.activity"},
	{IngressAppActivityOpenRequestComplete, OperationAppActivityOpenRequestComplete, AppOperationIDAppActivityOpenRequestComplete, AuthorityClassAppAccess, "app.activity"},
	{IngressAgentSessionHandoffReceiverGet, OperationAgentSessionHandoffReceiverGet, AppOperationIDAgentSessionHandoffReceiverGet, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionRouteSubmit, OperationAgentSessionRouteSubmit, AppOperationIDAgentSessionRouteSubmit, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionSplitRedirect, OperationAgentSessionSplitRedirect, AppOperationIDAgentSessionSplitRedirect, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionSubmissionLookup, OperationAgentSessionSubmissionLookup, AppOperationIDAgentSessionSubmissionLookup, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionAttachmentUpload, OperationAgentSessionAttachmentUpload, AppOperationIDAgentSessionAttachmentUpload, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionAttachmentRead, OperationAgentSessionAttachmentRead, AppOperationIDAgentSessionAttachmentRead, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentBodyPCAttachmentRead, OperationAgentBodyPCAttachmentRead, AppOperationIDAgentBodyPCAttachmentRead, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentSessionGet, OperationAgentSessionGet, AppOperationIDAgentSessionGet, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionList, OperationAgentSessionList, AppOperationIDAgentSessionList, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionUpdate, OperationAgentSessionUpdate, AppOperationIDAgentSessionUpdate, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionDelete, OperationAgentSessionDelete, AppOperationIDAgentSessionDelete, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionOverviewWatch, OperationAgentSessionOverviewWatch, AppOperationIDAgentSessionOverviewWatch, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionBrainEventsSubscribe, OperationAgentSessionBrainEventsSubscribe, AppOperationIDAgentSessionBrainEventsSubscribe, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentSessionBrainTurnStop, OperationAgentSessionBrainTurnStop, AppOperationIDAgentSessionBrainTurnStop, AuthorityClassAppAccess, "agent.local"},
	{IngressAgentBodyPCRegister, OperationAgentBodyPCRegister, AppOperationIDAgentBodyPCRegister, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCHeartbeat, OperationAgentBodyPCHeartbeat, AppOperationIDAgentBodyPCHeartbeat, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCUnregister, OperationAgentBodyPCUnregister, AppOperationIDAgentBodyPCUnregister, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCOutboxSubscribe, OperationAgentBodyPCOutboxSubscribe, AppOperationIDAgentBodyPCOutboxSubscribe, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCOutboxAck, OperationAgentBodyPCOutboxAck, AppOperationIDAgentBodyPCOutboxAck, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCSideEffectAuthorize, OperationAgentBodyPCSideEffectAuthorize, AppOperationIDAgentBodyPCSideEffectAuthorize, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCStepStream, OperationAgentBodyPCStepStream, AppOperationIDAgentBodyPCStepStream, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyPCProjectionReport, OperationAgentBodyPCProjectionReport, AppOperationIDAgentBodyPCProjectionReport, AuthorityClassAppAccess, "agent.body.pc"},
	{IngressAgentBodyAppRegister, OperationAgentBodyAppRegister, AppOperationIDAgentBodyAppRegister, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppHeartbeat, OperationAgentBodyAppHeartbeat, AppOperationIDAgentBodyAppHeartbeat, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppUnregister, OperationAgentBodyAppUnregister, AppOperationIDAgentBodyAppUnregister, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppOutboxSubscribe, OperationAgentBodyAppOutboxSubscribe, AppOperationIDAgentBodyAppOutboxSubscribe, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppOutboxAck, OperationAgentBodyAppOutboxAck, AppOperationIDAgentBodyAppOutboxAck, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppSideEffectAuthorize, OperationAgentBodyAppSideEffectAuthorize, AppOperationIDAgentBodyAppSideEffectAuthorize, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppStepStream, OperationAgentBodyAppStepStream, AppOperationIDAgentBodyAppStepStream, AuthorityClassAppAccess, "agent.body.app"},
	{IngressAgentBodyAppProjectionReport, OperationAgentBodyAppProjectionReport, AppOperationIDAgentBodyAppProjectionReport, AuthorityClassAppAccess, "agent.body.app"},
	{IngressRemoteAppTunnelServe, OperationRemoteAppTunnelServe, AppOperationIDRemoteAppTunnelServe, AuthorityClassAppAccess, "remote.tunnel"},
	{IngressRemoteAppTunnelStatusGet, OperationRemoteAppTunnelStatusGet, AppOperationIDRemoteAppTunnelStatusGet, AuthorityClassAppAccess, "remote.tunnel"},
	{IngressRemoteAppWakeRequest, OperationRemoteAppWakeRequest, AppOperationIDRemoteAppWakeRequest, AuthorityClassAppAccess, "remote.tunnel"},
}

// Supplemental scope domains that widen non-privileged AgentSessionService
// visibility or companion routing on operations already admitted under
// agent.local. They carry no built-in app_id privilege.
const (
	DomainAgentSessionManage Domain = "agent.session.manage"
	DomainAgentPersonal      Domain = "agent.personal"
	DomainAgentCompanion     Domain = "agent.companion"
)

type Classification struct {
	Operation Operation
	Class     AuthorityClass
	Domain    Domain
}

type compiledAppOperationContract struct {
	byIngress        map[Ingress]Classification
	byOperation      map[Operation]Classification
	supportedDomains map[string]struct{}
	err              error
}

var (
	canonicalContractOnce sync.Once
	canonicalContract     compiledAppOperationContract
)

func compiledCanonicalContract() compiledAppOperationContract {
	canonicalContractOnce.Do(func() {
		canonicalContract = compileContractRows(canonicalAppOperationContract[:])
	})
	return canonicalContract
}

func compileContractRows(rows []contractRow) compiledAppOperationContract {
	if err := validateContractRows(rows); err != nil {
		return compiledAppOperationContract{err: err}
	}
	byIngress := make(map[Ingress]Classification, len(rows))
	byOperation := make(map[Operation]Classification, len(rows))
	supportedDomains := map[string]struct{}{
		string(DomainAgentSessionManage): {},
		string(DomainAgentPersonal):      {},
		string(DomainAgentCompanion):     {},
	}
	for _, row := range rows {
		classification := Classification{Operation: row.operation, Class: row.class, Domain: row.domain}
		byIngress[row.ingress] = classification
		byOperation[row.operation] = classification
		if row.class == AuthorityClassAppAccess {
			supportedDomains[string(row.domain)] = struct{}{}
		}
	}
	return compiledAppOperationContract{
		byIngress:        byIngress,
		byOperation:      byOperation,
		supportedDomains: supportedDomains,
	}
}

func ClassifyIngress(ingress Ingress) (Classification, error) {
	contract := compiledCanonicalContract()
	if contract.err != nil {
		return Classification{}, contract.err
	}
	classification, ok := contract.byIngress[ingress]
	if !ok {
		return Classification{}, ErrOperationUnknown
	}
	return classification, nil
}

func ClassifyOperation(operation Operation) (Classification, error) {
	contract := compiledCanonicalContract()
	if contract.err != nil {
		return Classification{}, contract.err
	}
	classification, ok := contract.byOperation[operation]
	if !ok {
		return Classification{}, ErrOperationUnknown
	}
	return classification, nil
}

// IsSupportedDomain derives declaration support from the canonical operation
// map and its closed scope-widening domains rather than maintaining an open
// domain list.
func IsSupportedDomain(value string) bool {
	contract := compiledCanonicalContract()
	if contract.err != nil {
		return false
	}
	_, ok := contract.supportedDomains[value]
	return ok
}

func validateContractRows(rows []contractRow) error {
	if len(rows) != len(canonicalAppOperationContract) {
		return fmt.Errorf("%w: expected %d rows", ErrContractInvalid, len(canonicalAppOperationContract))
	}
	seenIngress := make(map[Ingress]struct{}, len(rows))
	seenOperation := make(map[Operation]struct{}, len(rows))
	seenID := make(map[string]struct{}, len(rows))
	for index, row := range rows {
		if row.ingress == IngressUnknown || row.operation == OperationUnknown || row.id == "" {
			return fmt.Errorf("%w: row %d is unclassified", ErrContractInvalid, index)
		}
		if _, duplicate := seenIngress[row.ingress]; duplicate {
			return fmt.Errorf("%w: duplicate ingress", ErrContractInvalid)
		}
		if _, duplicate := seenOperation[row.operation]; duplicate {
			return fmt.Errorf("%w: duplicate operation", ErrContractInvalid)
		}
		if _, duplicate := seenID[row.id]; duplicate {
			return fmt.Errorf("%w: duplicate AppOperationId", ErrContractInvalid)
		}
		seenIngress[row.ingress] = struct{}{}
		seenOperation[row.operation] = struct{}{}
		seenID[row.id] = struct{}{}
		switch row.class {
		case AuthorityClassBase:
			if row.domain != "" {
				return fmt.Errorf("%w: Base row has a domain", ErrContractInvalid)
			}
		case AuthorityClassAppAccess:
			if row.domain == "" {
				return fmt.Errorf("%w: AppAccess row has no domain", ErrContractInvalid)
			}
		default:
			return fmt.Errorf("%w: row has no explicit classification", ErrContractInvalid)
		}
	}
	return nil
}
