use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use serde_json::Value as JsonValue;

#[napi(object)]
pub struct NativeJsonOutcome {
    pub status: String,
    pub value: Option<JsonValue>,
    pub reason_code: Option<String>,
    pub retryable: Option<bool>,
    pub reason_metadata: Option<JsonValue>,
    pub diagnostic: Option<JsonValue>,
}

#[napi(object)]
pub struct NativeBytesOutcome {
    pub status: String,
    pub value: Option<Buffer>,
    pub reason_code: Option<String>,
    pub retryable: Option<bool>,
    pub reason_metadata: Option<JsonValue>,
    pub diagnostic: Option<JsonValue>,
}

#[napi(object)]
pub struct NativeFirstPartyProductInput {
    pub method_id: String,
    pub request_bytes: Buffer,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeFirstPartyProductUnaryInput {
    pub method_id: String,
    pub request_bytes: Buffer,
    pub timeout_ms: Option<u32>,
    pub request_id: String,
}

#[napi(object)]
pub struct NativeFirstPartyProductClientStreamInput {
    pub method_id: String,
    pub request_frames: Vec<Buffer>,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeFirstPartyProductUnaryCancelInput {
    pub request_id: String,
}

#[napi(object)]
pub struct NativeFirstPartyProductStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeBundledAppRuntimeInput {
    pub app_id: String,
    pub method_id: String,
    pub request_bytes: Buffer,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeBundledAppUnaryInput {
    pub app_id: String,
    pub method_id: String,
    pub request_bytes: Buffer,
    pub timeout_ms: Option<u32>,
    pub request_id: String,
}

#[napi(object)]
pub struct NativeBundledAppClientStreamInput {
    pub app_id: String,
    pub method_id: String,
    pub request_frames: Vec<Buffer>,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeBundledAppStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeBundledAppStreamNextOutcome {
    pub status: String,
    pub value: Option<Buffer>,
    pub completed: Option<bool>,
    pub reason_code: Option<String>,
    pub retryable: Option<bool>,
    pub reason_metadata: Option<JsonValue>,
    pub diagnostic: Option<JsonValue>,
}

#[napi(object)]
pub struct NativeDesktopAccountBeginLoginInput {
    pub redirect_uri: String,
    pub callback_origin: String,
    pub requested_scopes: Vec<String>,
    pub ttl_seconds: i32,
}

#[napi(object)]
pub struct NativeDesktopAccountCompleteLoginInput {
    pub login_attempt_id: String,
    pub code: String,
    pub state: String,
    pub nonce: String,
    pub redirect_uri: String,
    pub callback_origin: String,
}

#[napi(object)]
pub struct NativeDesktopAccountRealmUnaryInput {
    pub method_id: String,
    pub request_json: String,
    pub timeout_ms: i32,
    pub idempotency_key: Option<String>,
}

#[napi(object)]
pub struct NativeDesktopAccountActionInput {
    pub reason: String,
}

#[napi(object)]
pub struct NativeDesktopAccountSessionEventsOpenInput {
    pub after_sequence: String,
}

#[napi(object)]
pub struct NativeDesktopAccountSessionEventsStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeDeveloperModeSetInput {
    pub enabled: bool,
}

#[napi(object)]
pub struct NativeLocalDevelopmentRegisterInput {
    pub expected_app_id: String,
    pub project_root: String,
    pub shell: String,
    pub supervisor_run_id: String,
}

#[napi(object)]
pub struct NativeLocalDevelopmentRegistrationInput {
    pub registration_handle: String,
}

#[napi(object)]
pub struct NativeLocalDevelopmentLaunchInput {
    pub registration_handle: String,
    pub supervisor_run_id: String,
    pub shell: String,
    pub host_executable_path: String,
    pub renderer_origin: String,
    pub host_arguments: Vec<String>,
    pub working_directory: String,
}

#[napi(object)]
pub struct NativeLocalDevelopmentRunInput {
    pub supervisor_run_id: String,
}

#[napi(object)]
pub struct NativeInstalledAppLaunchInput {
    pub launch_selector: String,
}

#[napi(object)]
pub struct NativeInstalledAppRunInput {
    pub launch_id: String,
}

#[napi(object)]
pub struct NativeInstalledAppUninstallInput {
    pub job_id: String,
    pub launch_selector: String,
}

#[napi(object)]
pub struct NativeLocalDevelopmentEndRunInput {
    pub registration_handle: String,
    pub supervisor_run_id: String,
}

#[napi(object)]
pub struct NativeLocalDevelopmentWebPeerConnectInput {
    pub registration_handle: String,
    pub supervisor_run_id: String,
    pub origin: String,
    pub offer_sdp: String,
}

#[napi(object)]
pub struct NativeLocalDevelopmentWebPeersDisconnectInput {
    pub registration_handle: String,
    pub supervisor_run_id: String,
    pub connection_ids: Vec<String>,
}

#[napi(object)]
pub struct NativeAppAIConfigOverwriteInput {
    pub slot_id: Option<String>,
    pub expected_revision: String,
    pub capabilities: JsonValue,
}

#[napi(object)]
pub struct NativeAIConfigLocalOptionsInput {
    pub kind: String,
    pub capability_contract: String,
    pub connector_ref: Option<String>,
    pub executor_ref: Option<String>,
    pub search: Option<String>,
    pub refresh_live: Option<bool>,
    pub slot_id: Option<String>,
}

#[napi(object)]
pub struct NativeAppAIConfigSeedInput {
    pub slots: JsonValue,
}

#[napi(object)]
pub struct NativeAppAIConfigDeleteSlotInput {
    pub slot_id: String,
    pub expected_revision: String,
}

#[napi(object)]
pub struct NativeTextTurnMessage {
    pub role: String,
    pub text: String,
    pub turn_items: Option<Vec<JsonValue>>,
    pub parts: Option<Vec<JsonValue>>,
}

#[napi(object)]
pub struct NativeTextTurnInput {
    pub timeout_ms: Option<f64>,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
    pub reasoning: Option<JsonValue>,
    pub messages: Vec<NativeTextTurnMessage>,
    pub temperature: Option<f64>,
    pub top_p: Option<f64>,
    pub max_tokens: Option<f64>,
    pub top_k: Option<f64>,
    pub presence_penalty: Option<f64>,
    pub frequency_penalty: Option<f64>,
    pub stop: Option<Vec<String>>,
    pub seed: Option<f64>,
    pub tools: Option<Vec<JsonValue>>,
    pub tool_choice: Option<JsonValue>,
    pub response_format: Option<JsonValue>,
}

#[napi(object)]
pub struct NativeScenarioExecuteInput {
    pub spec: JsonValue,
    /// Host-generated call identity used only for cancel and release.
    pub request_id: String,
    /// Caller deadline in ms, up to 120000 or 300000 for text with function tools.
    pub timeout_ms: Option<f64>,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[napi(object)]
pub struct NativeScenarioExecuteCallInput {
    pub request_id: String,
}

#[napi(object)]
pub struct NativeScenarioJobSubmitInput {
    pub spec: JsonValue,
    pub timeout_ms: Option<f64>,
    pub client_submission_id: Option<String>,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[napi(object)]
pub struct NativeScenarioJobGetInput {
    pub job_id: Option<String>,
    pub client_submission_id: Option<String>,
}

#[napi(object)]
pub struct NativeScenarioJobInput {
    pub job_id: String,
}

#[napi(object)]
pub struct NativeScenarioJobCancelInput {
    pub job_id: String,
    pub reason: String,
}

#[napi(object)]
pub struct NativeScenarioArtifactInput {
    pub artifact_id: String,
}

#[napi(object)]
pub struct NativeScenarioArtifactUploadInput {
    pub bytes: Option<Buffer>,
    pub mime_type: String,
    pub source: Option<serde_json::Value>,
    pub audio_preparation: Option<serde_json::Value>,
}

#[napi(object)]
pub struct NativeScenarioVoiceAssetsInput {
    pub page_size: i32,
    pub page_token: String,
}

#[napi(object)]
pub struct NativeVoiceAssetDeleteInput {
    pub voice_asset_id: String,
}

#[napi(object)]
pub struct NativeScenarioStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeWorldCoreListInput {
    pub take: Option<u32>,
    pub visibility: Option<String>,
}

#[napi(object)]
pub struct NativeWorldCoreCreateInput {
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativePersonaCharacterListOwnedInput {
    pub world_id: Option<String>,
    pub visibility: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[napi(object)]
pub struct NativePersonaCharacterGetOwnedInput {
    pub persona_character_id: String,
}

#[napi(object)]
pub struct NativePersonaCharacterCreateInput {
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativePersonaCharacterReplaceInput {
    pub persona_character_id: String,
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativePersonaCharacterDeleteInput {
    pub persona_character_id: String,
}

#[napi(object)]
pub struct NativeStorageReadInput {
    pub relative_path: String,
}

#[napi(object)]
pub struct NativeStorageWriteInput {
    pub relative_path: String,
    pub value: JsonValue,
}

#[napi(object)]
pub struct NativeStorageRemoveInput {
    pub relative_path: String,
}

#[napi(object)]
pub struct NativeAssetListInput {
    pub prefix: String,
    pub cursor: String,
    pub page_size: i32,
}

#[napi(object)]
pub struct NativeAssetWriteOpenInput {
    pub relative_path: String,
    pub media_type: String,
    pub overwrite: bool,
    pub expected_sha256: Option<String>,
}

#[napi(object)]
pub struct NativeAssetWriteChunkInput {
    pub stream_id: String,
    pub body_chunk: Buffer,
}

#[napi(object)]
pub struct NativeAssetReadInput {
    pub relative_path: String,
    pub offset: Option<f64>,
    pub length: Option<f64>,
}

#[napi(object)]
pub struct NativeAssetMoveInput {
    pub from_relative_path: String,
    pub to_relative_path: String,
    pub overwrite: bool,
}

#[napi(object)]
pub struct NativeAssetAdoptInput {
    pub artifact_id: String,
    pub relative_path: String,
    pub overwrite: bool,
}

#[napi(object)]
pub struct NativeAssetReadNextOutcome {
    pub status: String,
    pub value: Option<Buffer>,
    pub completed: Option<bool>,
    pub reason_code: Option<String>,
    pub retryable: Option<bool>,
    pub reason_metadata: Option<JsonValue>,
}

#[napi(object)]
pub struct NativeConversationOpenInput {
    pub agent_handle: String,
}

#[napi(object)]
pub struct NativeConversationSendInput {
    pub retry_of_turn_id: Option<String>,
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub request_id: String,
    pub parts: JsonValue,
}

#[napi(object)]
pub struct NativeConversationAttachmentUploadInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub mime_type: String,
    pub display_name: Option<String>,
    pub bytes: Buffer,
}

#[napi(object)]
pub struct NativeConversationArtifactReadInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub artifact_id: String,
}

#[napi(object)]
pub struct NativeConversationVoiceTranscriptionInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub request_id: String,
    pub mime_type: String,
    pub audio_bytes: Buffer,
}

#[napi(object)]
pub struct NativeConversationVoiceTranscriptionCancelInput {
    pub request_id: String,
}

#[napi(object)]
pub struct NativeConversationVoiceRenderInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub message_id: String,
    pub request_id: String,
}

#[napi(object)]
pub struct NativeConversationInterruptInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub expected_turn_id: Option<String>,
}

#[napi(object)]
pub struct NativeConversationScopeInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
}

#[napi(object)]
pub struct NativeDisplayRequestInput {
    pub action: String,
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub receiver_ref: String,
    pub request_id: String,
    pub quiet: Option<bool>,
}

#[napi(object)]
pub struct NativeDisplayReceiveInput {
    pub action: String,
    pub display_id: String,
    pub material: String,
    pub offset: f64,
    pub voice_id: String,
}

#[napi(object)]
pub struct NativeEmbodimentSubscribeInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub after_sequence: String,
}

#[napi(object)]
pub struct NativeConversationStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeAppActivityPutInput {
    pub key: String,
    pub revision: f64,
    pub kind: String,
    pub todo_state: Option<String>,
    pub attention: bool,
    pub title: String,
    pub summary: Option<String>,
    pub object_ref: Option<String>,
    pub activity_type: String,
    pub data_json: Option<String>,
    pub occurred_at_seconds: String,
    pub occurred_at_nanos: u32,
    pub agent_handle: Option<String>,
}

#[napi(object)]
pub struct NativeAppActivityListInput {
    pub source_ref: Option<String>,
    pub kind: Option<String>,
    pub todo_states: Vec<String>,
    pub agent_ref: Option<String>,
    pub occurred_after_seconds: Option<String>,
    pub occurred_after_nanos: Option<u32>,
    pub occurred_before_seconds: Option<String>,
    pub occurred_before_nanos: Option<u32>,
    pub page_size: u32,
    pub page_token: Option<String>,
}

#[napi(object)]
pub struct NativeAppActivitySubscribeInput {
    pub after_change_seq: String,
}

#[napi(object)]
pub struct NativeAppActivityMarkReadInput {
    pub activity_id: String,
    pub displayed_revision: f64,
}

#[napi(object)]
pub struct NativeAppActivityOpenInput {
    pub activity_id: String,
}

#[napi(object)]
pub struct NativeAppActivityOpenRequestCompleteInput {
    pub delivery_id: String,
    pub completion: String,
}

#[napi(object)]
pub struct NativeAiRealtimeOpenInput {
    pub interaction_mode: Option<String>,
    pub input_audio: JsonValue,
    pub audio_output_enabled: bool,
    pub turn_detection: Option<String>,
    pub initial_instruction: String,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[napi(object)]
pub struct NativeVisualSessionOpenInput {
    pub mode: Option<String>,
    pub portrait_artifact_id: Option<String>,
    pub persona: Option<String>,
    pub voice_asset_id: Option<String>,
    pub transform_kind: Option<String>,
    pub instruction: Option<String>,
    pub image_artifact_ids: Option<Vec<String>>,
    pub resolution: Option<String>,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[napi(object)]
pub struct NativeVisualSessionAppendInput {
    pub reference_kind: Option<String>,
    pub image_artifact_id: Option<String>,
    pub transform_kind: Option<String>,
    pub instruction: Option<String>,
    pub image_artifact_ids: Option<Vec<String>>,
    pub visual_session_id: String,
    pub generation: String,
    pub sequence: String,
    pub kind: String,
    pub text: Option<String>,
    pub pcm_base64: Option<String>,
}

#[napi(object)]
pub struct NativeVisualSessionInterruptInput {
    pub visual_session_id: String,
    pub generation: String,
}

#[napi(object)]
pub struct NativeVisualSessionCloseInput {
    pub visual_session_id: String,
}

#[napi(object)]
pub struct NativeVideoSessionOpenInput {
    pub reference_image_artifact_id: String,
    pub width: u32,
    pub height: u32,
    pub pixel_format: String,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}
#[napi(object)]
pub struct NativeVideoSessionScopeInput {
    pub video_session_id: String,
    pub generation: String,
}
#[napi(object)]
pub struct NativeVideoSessionFrameInput {
    pub video_session_id: String,
    pub generation: String,
    pub sequence: String,
    pub timestamp_us: String,
    pub frame_base64: String,
}

#[napi(object)]
pub struct NativeAiRealtimeAppendInput {
    pub realtime_session_id: String,
    pub generation: String,
    pub input: JsonValue,
}

#[napi(object)]
pub struct NativeAiRealtimeOwnerControlInput {
    pub realtime_session_id: String,
    pub generation: String,
    pub request_id: String,
    pub control: String,
}

#[napi(object)]
pub struct NativeAiRealtimeSessionInput {
    pub realtime_session_id: String,
    pub generation: String,
}

#[napi(object)]
pub struct NativeAiRealtimeOutputInterruptInput {
    pub realtime_session_id: String,
    pub generation: String,
    pub output_track_id: String,
}

#[napi(object)]
pub struct NativeAgentRealtimeOpenInput {
    pub agent_handle: String,
    pub conversation_anchor_id: Option<String>,
    pub input_audio: JsonValue,
    pub turn_detection: String,
}

#[napi(object)]
pub struct NativeAgentRealtimeAppendInput {
    pub agent_handle: String,
    pub realtime_session_id: String,
    pub generation: String,
    pub input: JsonValue,
}

#[napi(object)]
pub struct NativeAgentRealtimeSessionInput {
    pub agent_handle: String,
    pub realtime_session_id: String,
    pub generation: String,
}

#[napi(object)]
pub struct NativeAgentRealtimeOutputInterruptInput {
    pub agent_handle: String,
    pub realtime_session_id: String,
    pub generation: String,
    pub output_track_id: String,
    pub interrupt_agent_turn: bool,
}

#[napi(object)]
pub struct NativeRealtimeStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeRealmChatListInput {
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

#[napi(object)]
pub struct NativeRealmRealtimeSubscribeInput {
    pub channel_id: String,
    pub target: JsonValue,
}

#[napi(object)]
pub struct NativeRealmRealtimeAckInput {
    pub channel_id: String,
    pub subscription_id: String,
    pub cursor: String,
}

#[napi(object)]
pub struct NativeRealmRealtimeSubscriptionInput {
    pub channel_id: String,
    pub subscription_id: String,
}

#[napi(object)]
pub struct NativeRealmRealtimeChannelInput {
    pub channel_id: String,
}

#[napi(object)]
pub struct NativeAgentHandleInput {
    pub agent_handle: String,
}

#[napi(object)]
pub struct NativeAgentPresentationAssetReadInput {
    pub agent_handle: String,
    pub asset_ref: String,
}

#[napi(object)]
pub struct NativeAgentMemoryInspectInput {
    pub agent_handle: String,
    pub limit: u32,
    pub page_token: String,
}

#[napi(object)]
pub struct NativeAgentManagerSnapshotInput {
    pub agent_handle: String,
    pub conversation_anchor_id: Option<String>,
}

#[napi(object)]
pub struct NativeAgentUpdateAutonomyInput {
    pub agent_handle: String,
    pub expected_autonomy_revision: String,
    pub intent: JsonValue,
}

#[napi(object)]
pub struct NativeAgentUpdateConversationContextInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub expected_context_revision: String,
    pub first_turn_sequence: String,
    pub omit_supplemental_context: bool,
}

#[napi(object)]
pub struct NativeAgentPresentationAssetInput {
    pub role: String,
    pub file_name: String,
    pub media_type: String,
    pub content: Buffer,
    pub sha256: String,
}

#[napi(object)]
pub struct NativeAgentCommitPresentationInput {
    pub agent_handle: String,
    pub expected_presentation_revision: String,
    pub intent: JsonValue,
    pub imported_assets: Vec<NativeAgentPresentationAssetInput>,
}

#[napi(object)]
pub struct NativeAgentMemoryCorrectInput {
    pub agent_handle: String,
    pub memory_id: String,
    pub corrected_content: String,
}

#[napi(object)]
pub struct NativeAgentMemoryForgetInput {
    pub agent_handle: String,
    pub memory_ids: Vec<String>,
    pub confirmed: bool,
}

#[napi(object)]
pub struct NativeAgentMemorySwitchInput {
    pub agent_handle: String,
    pub enabled: bool,
}

#[napi(object)]
pub struct NativeAgentMemoryDeleteInput {
    pub agent_handle: String,
    pub confirmed: bool,
}

#[napi(object)]
pub struct NativeWorldCoreGetInput {
    pub world_id: String,
}

#[napi(object)]
pub struct NativeWorldCoreReplaceInput {
    pub world_id: String,
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativeWorldCharacterListInput {
    pub world_id: String,
    pub visibility: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[napi(object)]
pub struct NativeWorldCharacterGetInput {
    pub character_id: String,
}

#[napi(object)]
pub struct NativeWorldCharacterCreateInput {
    pub world_id: String,
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativeWorldCharacterReplaceInput {
    pub character_id: String,
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativeWorldEntityListInput {
    pub world_id: String,
    pub kind: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[napi(object)]
pub struct NativeWorldEntityGetInput {
    pub entity_id: String,
}

#[napi(object)]
pub struct NativeWorldEntityCreateInput {
    pub world_id: String,
    pub body: JsonValue,
}

#[napi(object)]
pub struct NativeWorldRelationshipListInput {
    pub world_id: String,
    pub entity_id: Option<String>,
    pub source_entity_id: Option<String>,
    pub target_entity_id: Option<String>,
    pub r#type: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[napi(object)]
pub struct NativeWorldRelationshipGetInput {
    pub relationship_id: String,
}

#[napi(object)]
pub struct NativeConversationFollowUpInput {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub task_id: String,
    pub expected_revision: String,
}

#[napi(object)]
pub struct NativeLocalAppAgentSessionInput {
    pub method_id: String,
    pub request_bytes: Buffer,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeLocalAppAgentSessionStreamInput {
    pub stream_id: String,
}

#[napi(object)]
pub struct NativeLocalAppTunnelRouteRule {
    pub path: String,
    pub methods: Option<Vec<String>>,
    pub websocket: Option<bool>,
}

#[napi(object)]
pub struct NativeLocalAppTunnelOpenInput {
    pub routes: Vec<NativeLocalAppTunnelRouteRule>,
}

#[napi(object)]
pub struct NativeLocalAppTunnelSendInput {
    pub tunnel_id: String,
    pub frame_bytes: Buffer,
}

#[napi(object)]
pub struct NativeLocalAppTunnelStreamInput {
    pub tunnel_id: String,
}

#[napi(object)]
pub struct NativeLocalAppTunnelNextOutcome {
    pub status: String,
    pub value: Option<Buffer>,
    pub completed: Option<bool>,
    pub reason_code: Option<String>,
    pub retryable: Option<bool>,
    pub reason_metadata: Option<JsonValue>,
    pub diagnostic: Option<JsonValue>,
}

#[napi(object)]
pub struct NativeHarnessJobProcessInput {
    pub executable: String,
    pub args: Vec<String>,
    pub working_directory: String,
    pub env: Option<JsonValue>,
    pub timeout_ms: Option<u32>,
    pub max_output_bytes: Option<u32>,
}

#[napi(object)]
pub struct NativeHarnessJobWaitInput {
    pub job_id: String,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeHarnessJobKillInput {
    pub job_id: String,
}

#[napi(object)]
pub struct NativeHarnessJobReadOutputInput {
    pub job_id: String,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct NativeHarnessJobPollInput {
    pub job_id: String,
    pub release_if_exited: Option<bool>,
}

#[napi(object)]
pub struct NativeHarnessVerifyPathInput {
    pub workspace_root: String,
    pub relative_path: String,
    pub expect_directory: Option<bool>,
}

#[napi(object)]
pub struct NativeHarnessSecureReadInput {
    pub offset: Option<i64>,
    pub workspace_root: String,
    pub relative_path: String,
    pub max_bytes: Option<u32>,
}

#[napi(object)]
pub struct NativeHarnessSecureWriteInput {
    pub workspace_root: String,
    pub relative_path: String,
    pub content: Buffer,
    pub precondition_sha256: Option<String>,
    pub allow_create: Option<bool>,
    pub must_not_exist: Option<bool>,
    pub snapshot_path: Option<String>,
    pub snapshot_root: Option<String>,
}

#[napi(object)]
pub struct NativeHarnessSecureDeleteInput {
    pub workspace_root: String,
    pub relative_path: String,
    pub precondition_sha256: Option<String>,
    pub snapshot_path: Option<String>,
    pub snapshot_root: Option<String>,
}
