#![deny(unsafe_code)]

mod adapters;
#[path = "windows_local_app/agent_utopia.rs"]
mod agent_utopia_contract;
pub use agent_utopia_contract::{
    parse_agent_utopia_update_input, validate_agent_utopia_update_input,
    ParsedAgentUtopiaUpdateInput,
};
#[path = "windows_local_app/tunnel.rs"]
mod local_app_tunnel;
pub use local_app_tunnel::{
    validate_local_app_tunnel_frame_bytes, validate_local_app_tunnel_routes,
    LocalAppTunnelFrameReceiver, LocalAppTunnelOpenRequest, LocalAppTunnelOpenResult,
    LocalAppTunnelRouteRule, LocalAppTunnelSender, MAX_LOCAL_APP_TUNNEL_FRAME_BYTES,
    MAX_LOCAL_APP_TUNNEL_ROUTES,
};
mod asset_reveal;
mod bundled_app_profiles_generated;
mod bundled_avatar;
pub use bundled_app_profiles_generated::BundledApp;
mod carrier;
mod desktop_account;
mod desktop_client_stream;
mod desktop_stream;
mod desktop_unary;
mod first_party_product;
mod first_party_profiles_generated;
mod grpc_limits;
mod grpc_status;
pub mod harness_security;
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod windows_harness_security;
#[cfg(target_os = "macos")]
mod selected_model_file;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod host_profile;
mod installed_app;
mod local_development;
pub use installed_app::{InstalledAppLaunchOutcome, InstalledAppRunAccess};
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos_data_root;
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos_peer_trust;
#[cfg(all(target_os = "macos", not(feature = "macos-source-local-development")))]
mod macos_profile;
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos_service_control;
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos_supervised_process;
mod reason;
mod service;
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod windows_asset_reveal;
#[cfg(any(
    test,
    all(target_os = "windows", feature = "windows-source-local-development")
))]
mod windows_source_policy;

#[cfg(all(
    feature = "windows-source-local-development",
    not(target_os = "windows")
))]
compile_error!("windows-source-local-development requires a Windows target");

// The carrier uses a subset of the shared Runtime protocol.
#[allow(
    dead_code,
    clippy::doc_lazy_continuation,
    clippy::enum_variant_names,
    clippy::large_enum_variant
)]
mod generated {
    tonic::include_proto!("nimi.runtime.v1");
}
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod installed_app_control;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod runtime_service_mode;
#[cfg(all(
    target_os = "windows",
    not(feature = "windows-source-local-development")
))]
#[allow(unsafe_code)]
mod windows_data_root;
#[cfg(all(target_os = "windows", feature = "windows-source-local-development"))]
#[allow(unsafe_code)]
#[path = "windows_data_root_source_local_development.rs"]
mod windows_data_root;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod windows_desktop_account;
#[cfg(any(target_os = "windows", target_os = "macos"))]
#[allow(unsafe_code)]
mod windows_local_app;
#[cfg(any(target_os = "windows", target_os = "macos"))]
#[allow(unsafe_code)]
mod windows_local_development;
#[cfg(any(target_os = "windows", target_os = "macos"))]
#[cfg(all(
    target_os = "windows",
    not(feature = "windows-source-local-development")
))]
#[allow(unsafe_code)]
mod windows_peer_trust;
#[cfg(all(target_os = "windows", feature = "windows-source-local-development"))]
#[allow(unsafe_code)]
#[path = "windows_peer_trust_source_local_development.rs"]
mod windows_peer_trust;
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod windows_process_identity;
#[cfg(all(
    target_os = "windows",
    not(feature = "windows-source-local-development")
))]
#[allow(unsafe_code)]
mod windows_product_admission;
#[cfg(any(
    test,
    all(
        target_os = "windows",
        not(feature = "windows-source-local-development")
    )
))]
mod windows_product_identity;
#[cfg(all(
    target_os = "windows",
    not(feature = "windows-source-local-development")
))]
pub fn windows_product_update_host() -> Result<(String, String), ProtectedCarrierError> {
    windows_product_admission::updater_host()
}
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod windows_service_control;
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod windows_supervised_process;
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub use installed_app_control::{
    focus_installed_app_process, installed_app_process_status, stop_installed_app_process,
};

#[cfg(not(target_os = "macos"))]
pub use adapters::MacOsLocalAppCarrier;
pub use adapters::{
    LinuxLocalAppCarrier, LinuxUnixSocketCarrier, WindowsLocalAppCarrier, WindowsNamedPipeCarrier,
};
pub use asset_reveal::reveal_local_app_asset_target;
pub use bundled_avatar::{
    BundledAppRuntimeClientStreamRequest, BundledAppRuntimeError, BundledAppRuntimeRequest,
    BundledAppRuntimeResponse, BundledAppRuntimeStreamReceiver,
};
pub use carrier::{
    DesktopControlFuture, ExecutionDiagnostic, LocalAppAIConfigDeleteSlotRequest,
    LocalAppAIConfigLocalOptionsRequest, LocalAppAIConfigOverwriteRequest,
    LocalAppAIConfigSeedRequest,
    LocalAppActivityListRequest, LocalAppActivityMarkReadRequest, LocalAppActivityOpenRequest,
    LocalAppActivityOpenRequestCompleteRequest, LocalAppActivityPutRequest,
    LocalAppActivitySubscribeRequest, LocalAppActivityTimestamp,
    LocalAppAgentCommitPresentationRequest, LocalAppAgentHandleRequest,
    LocalAppAgentManagerSnapshotRequest, LocalAppAgentMemoryCorrectRequest,
    LocalAppAgentMemoryDeleteRequest, LocalAppAgentMemoryForgetRequest,
    LocalAppAgentMemoryInspectRequest, LocalAppAgentMemorySwitchRequest,
    LocalAppAgentPresentationAssetInput, LocalAppAgentPresentationAssetReadRequest,
    LocalAppAgentSessionRequest, LocalAppAgentSessionStreamReceiver,
    LocalAppAgentRealtimeAppendInputRequest, LocalAppAgentRealtimeOpenRequest,
    LocalAppAgentRealtimeOutputInterruptRequest, LocalAppAgentRealtimeSessionRequest,
    LocalAppAgentReference, LocalAppAgentUpdateAutonomyRequest,
    LocalAppAgentUpdateConversationContextRequest, LocalAppAiRealtimeAppendInputRequest,
    LocalAppAiRealtimeOpenRequest, LocalAppAiRealtimeOutputInterruptRequest,
    LocalAppAiRealtimeOwnerControlRequest, LocalAppAiRealtimeSessionRequest,
    LocalAppArtifactUploadSource, LocalAppAssetAdoptRequest, LocalAppAssetListRequest,
    LocalAppAssetListResult, LocalAppAssetMoveRequest, LocalAppAssetRange,
    LocalAppAssetReadReceiver, LocalAppAssetReadRequest, LocalAppAssetReadResult,
    LocalAppAssetRecord, LocalAppAssetRemoveRequest, LocalAppAssetRemoveResult,
    LocalAppAssetRevealRequest, LocalAppAssetRevealTarget, LocalAppAssetStatRequest,
    LocalAppAssetWriteReceiver, LocalAppAssetWriteRequest, LocalAppAvatarHostTargetResolveRequest,
    LocalAppAvatarHostTargetResolveResult, LocalAppCanonicalAudioPreparation,
    LocalAppConversationArtifactReadRequest, LocalAppConversationArtifactReadResult,
    LocalAppConversationAttachmentUploadRequest, LocalAppConversationAttachmentUploadResult,
    LocalAppConversationEvent, LocalAppConversationEventKind,
    LocalAppConversationFollowUpCancelRequest, LocalAppConversationInputPart,
    LocalAppConversationInterruptRequest, LocalAppConversationInterruptResult,
    LocalAppConversationMessage, LocalAppConversationMessageReadRequest,
    LocalAppConversationMessageReadResult, LocalAppConversationMessageRole,
    LocalAppConversationMessageWindow, LocalAppConversationOpenRequest,
    LocalAppConversationOpenResult, LocalAppConversationQuote, LocalAppConversationQuoteInput,
    LocalAppConversationSendRequest, LocalAppConversationSendResult, LocalAppConversationSnapshot,
    LocalAppConversationSnapshotRequest, LocalAppConversationSubscribeRequest,
    LocalAppConversationSubscriptionReceiver, LocalAppConversationVoiceRenderRequest,
    LocalAppConversationVoiceRenderResult, LocalAppConversationVoiceTranscriptionRequest,
    LocalAppConversationVoiceTranscriptionResult, LocalAppCurrentUserDisplay,
    LocalAppCurrentUserStatus, LocalAppEmbodimentSnapshotRequest, LocalAppFeatureAvailability,
    LocalAppEmbodimentSubscribeRequest, LocalAppOperationError,
    LocalAppPersonaCharacterCreateRequest, LocalAppPersonaCharacterDeleteRequest,
    LocalAppPersonaCharacterGetOwnedRequest, LocalAppPersonaCharacterListOwnedRequest,
    LocalAppPersonaCharacterReplaceRequest, LocalAppRealmChatListRequest,
    LocalAppRealmRealtimeAckRequest, LocalAppRealmRealtimeChannelRequest,
    LocalAppRealmRealtimeOpenRequest, LocalAppRealmRealtimeSubscribeRequest,
    LocalAppRealmRealtimeSubscriptionRequest, LocalAppRealtimeSubscriptionReceiver,
    LocalAppReasonCode, LocalAppScenarioCancelRequest, LocalAppScenarioExecuteRequest,
    LocalAppScenarioGetRequest, LocalAppScenarioJobSubscribeRequest,
    LocalAppScenarioListVoiceAssetsRequest, LocalAppScenarioReadArtifactRequest,
    LocalAppScenarioStreamReceiver, LocalAppScenarioSubmitRequest,
    LocalAppScenarioUploadArtifactRequest, LocalAppSessionFuture, LocalAppSessionRebind,
    LocalAppSessionState, LocalAppSessionStatus, LocalAppSharedAgentAIConfigLocalOptionsRequest,
    LocalAppSharedAgentAIConfigOverwriteRequest, LocalAppStorageDocument,
    LocalAppStorageReadRequest, LocalAppStorageRemoveRequest, LocalAppStorageRemoveResult,
    LocalAppStorageWriteRequest, LocalAppTextMessage, LocalAppTextTurnRequest,
    LocalAppVisualSessionOpenRequest, LocalAppVisualSessionAppendRequest,
    LocalAppVisualSessionInterruptRequest, LocalAppVisualSessionCloseRequest,
    LocalAppVideoSessionFrameRequest, LocalAppVideoSessionOpenRequest,
    LocalAppVideoSessionScopeRequest, LocalAppWorldCharacterCreateRequest,
    LocalAppWorldCharacterGetRequest, LocalAppWorldCharacterListRequest,
    LocalAppWorldCharacterReplaceRequest, LocalAppWorldCoreCreateRequest,
    LocalAppWorldCoreGetRequest, LocalAppWorldCoreListRequest, LocalAppWorldCoreReplaceRequest,
    LocalAppWorldEntityCreateRequest, LocalAppWorldEntityGetRequest,
    LocalAppWorldEntityListRequest, LocalAppWorldRelationshipGetRequest,
    LocalAppWorldRelationshipListRequest, NimiDesktopControl, NimiLocalAppCarrier,
    NimiLocalAppSession, NimiProtectedLocalHostCarrier,
};
pub use desktop_account::{
    DeletedAccountOwner, DesktopAccountActionRequest, DesktopAccountAuditDiagnostic,
    DesktopAccountBeginLoginRequest, DesktopAccountBeginLoginResponse,
    DesktopAccountCompleteLoginRequest, DesktopAccountMutationResponse, DesktopAccountProjection,
    DesktopAccountRealmUnaryRequest, DesktopAccountRealmUnaryResponse,
    DesktopAccountSessionDeliveryKind, DesktopAccountSessionEvent,
    DesktopAccountSessionEventReceiver, DesktopAccountSessionEventsRequest,
    DesktopAccountSessionState, DesktopAccountSessionStatus, DesktopAccountSessionStatusRequest,
};
pub use first_party_product::{
    DesktopAccountProductClientStreamRequest, DesktopAccountProductStreamRequest,
    DesktopAccountProductUnaryRequest, DesktopFirstPartyProductError,
    DesktopFirstPartyProductStreamReceiver, DesktopFirstPartyProductUnaryResponse,
    DesktopMachineProductStreamRequest, DesktopMachineProductUnaryRequest,
};
pub use first_party_profiles_generated::{
    DesktopAccountProductStreamMethod, DesktopAccountProductUnaryMethod,
    DesktopMachineProductStreamMethod, DesktopMachineProductUnaryMethod,
    DESKTOP_ACCOUNT_PRODUCT_PROFILE_ID, DESKTOP_ACCOUNT_PRODUCT_STREAM_METHODS,
    DESKTOP_ACCOUNT_PRODUCT_UNARY_METHODS, DESKTOP_MACHINE_PRODUCT_PROFILE_ID,
    DESKTOP_MACHINE_PRODUCT_STREAM_METHODS, DESKTOP_MACHINE_PRODUCT_UNARY_METHODS,
};
pub use grpc_limits::{
    runtime_raw_client, RUNTIME_GRPC_MAX_MESSAGE_BYTES, RUNTIME_GRPC_MESSAGE_HEADROOM_BYTES,
    RUNTIME_MAX_INLINE_PAYLOAD_BYTES,
};
pub use grpc_status::execution_diagnostic_to_json;
pub use local_development::{
    DeveloperModeState, DeveloperModeStatus, LocalDevelopmentEndRunRequest,
    LocalDevelopmentLaunchOutcome, LocalDevelopmentLaunchRequest, LocalDevelopmentProject,
    LocalDevelopmentRegistration, LocalDevelopmentRegistrationRequest, LocalDevelopmentRunAccess,
    LocalDevelopmentRunAccessRequest, LocalDevelopmentShellKind,
    LocalDevelopmentWebPeerConnectOutcome, LocalDevelopmentWebPeerConnectRequest,
    LocalDevelopmentWebPeersDisconnectOutcome, LocalDevelopmentWebPeersDisconnectRequest,
    NimiHostError, NimiHostErrorReasonCode, LOCAL_DEVELOPMENT_TRUST_CLASS,
};
#[cfg(target_os = "macos")]
pub use macos_data_root::{prepare_fixed_runtime_data_root, FixedRuntimeDataRootError};
#[cfg(all(target_os = "macos", feature = "macos-source-local-development"))]
pub use macos_service_control::terminate_source_local_development_host;
#[cfg(target_os = "macos")]
pub use macos_service_control::{macos_runtime_service_registration, MacOsUnixSocketCarrier};
pub use reason::{ProtectedCarrierError, ProtectedCarrierReasonCode};
pub use generated::RuntimeMaintenanceCause;
pub use service::{
    FixedRuntimeServiceControl, RuntimeServiceAction, RuntimeServiceActionOutcome,
    RuntimeServiceMode, RuntimeServiceState, RuntimeServiceStatus,
};
#[cfg(target_os = "windows")]
pub use windows_data_root::{prepare_fixed_runtime_data_root, FixedRuntimeDataRootError};
#[cfg(target_os = "macos")]
pub use windows_local_app::MacOsLocalAppCarrier;
#[cfg(all(target_os = "windows", feature = "windows-source-local-development"))]
pub use windows_service_control::terminate_source_local_development_host;
#[cfg(target_os = "windows")]
pub use windows_service_control::{
    invalidate_verified_desktop_runtime_channel, open_verified_desktop_runtime_channel,
};

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos_app_supervisor;
#[cfg(target_os = "macos")]
pub use macos_app_supervisor::{
    manage_installed_apps, run_macos_app_supervisor, AppSupervisorCommand,
};
