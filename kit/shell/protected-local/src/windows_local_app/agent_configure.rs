use std::collections::BTreeMap;

use serde_json::{json, Map as JsonMap, Value as JsonValue};
use tonic::transport::Channel;

use crate::generated::{
    commit_local_app_agent_presentation_request::Payload as CommitPayload,
    get_agent_presentation_asset_chunk::Payload as ReadPayload, AgentContextProjectionReasonCode,
    AgentConversationSummaryStatus, AgentExecutionState, AgentLifecycleStatus,
    AgentLocalSourceContextState, AgentLocalSourceCoverageSection, AgentLocalSourceCoverageState,
    AgentPresentationAssetChunk, AgentPresentationAssetDescriptor, AgentPresentationAssetMetadata,
    AgentPresentationAssetRole, AgentPresentationFormat, AgentPresentationProfile,
    AgentPresentationProfilePatch, AgentResourcePackSelection, AgentSourceCognitionStatus,
    AgentTurnContextLaneId, AgentTurnContextLaneState, AgentTurnContextState,
    AgentTurnContextTruncationReason, CognitionMemoryEpistemicStatus, CognitionMemoryLifecycle,
    CognitionMemoryOutcome, CommitLocalAppAgentPresentationMetadata,
    CommitLocalAppAgentPresentationRequest, CorrectLocalAppAgentMemoryRequest,
    DeleteAllLocalAppAgentMemoryRequest, ForgetLocalAppAgentMemoryRequest,
    GetAgentPresentationAssetRequest, GetLocalAppAgentAutonomySnapshotRequest,
    GetLocalAppAgentManagerSnapshotRequest, GetLocalAppAgentPresentationSnapshotRequest,
    InspectLocalAppAgentMemoryRequest, LocalAppAgentAutonomyConfig, LocalAppAgentAutonomyIntent,
    LocalAppAgentAutonomyMode, LocalAppAgentAutonomyProjection,
    LocalAppAgentManagerActionAvailabilityState, LocalAppAgentManagerActionUnavailableReason,
    LocalAppAgentManagerProductAction, LocalAppAgentPresentationIntent,
    LocalAppAgentPresentationProjection, SetLocalAppAgentMemoryEnabledRequest,
    UpdateLocalAppAgentAutonomyRequest,
};
use crate::grpc_status::local_app_error_from_status;
use crate::{
    LocalAppAgentCommitPresentationRequest, LocalAppAgentHandleRequest,
    LocalAppAgentManagerSnapshotRequest, LocalAppAgentMemoryCorrectRequest,
    LocalAppAgentMemoryDeleteRequest, LocalAppAgentMemoryForgetRequest,
    LocalAppAgentMemoryInspectRequest, LocalAppAgentMemorySwitchRequest,
    LocalAppAgentPresentationAssetInput, LocalAppAgentPresentationAssetReadRequest,
    LocalAppAgentUpdateAutonomyRequest, LocalAppAgentUpdateConversationContextRequest,
    LocalAppOperationError, LocalAppReasonCode,
};

use super::{base64_bytes_output, invalid_payload, untrusted};

const AGENT_HANDLE_PREFIX: &str = "agent_ref_";
const AGENT_HANDLE_SUFFIX_BYTES: usize = 43;
const MAX_MEMORY_PAGE_SIZE: u32 = 100;
const MAX_MEMORY_PAGE_TOKEN_BYTES: usize = 1024;
const RESOURCE_PACK_MEDIA_TYPE: &str = "application/vnd.nimi.resource-pack+zip";
include!("resource_pack_support_generated.rs");

// @nimi-authority: rule.nimi.sdks.feature-clients.conversation-context-selection
pub(super) async fn update_conversation_context(
    channel: Channel,
    request: LocalAppAgentUpdateConversationContextRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    if request.expected_context_revision == 0
        || request.conversation_anchor_id.is_empty()
        || request.conversation_anchor_id.len() > 512
        || request.conversation_anchor_id.trim() != request.conversation_anchor_id
    {
        return Err(invalid_payload());
    }
    let expected_anchor = request.conversation_anchor_id.clone();
    let expected_revision = request.expected_context_revision;
    let expected_first = request.first_turn_sequence;
    let expected_omit = request.omit_supplemental_context;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .update_local_app_agent_conversation_context(
            crate::generated::UpdateLocalAppAgentConversationContextRequest {
                agent_handle: request.agent_handle,
                conversation_anchor_id: request.conversation_anchor_id,
                expected_context_revision: request.expected_context_revision,
                first_turn_sequence: request.first_turn_sequence,
                omit_supplemental_context: request.omit_supplemental_context,
            },
        )
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let projection = response.projection.ok_or_else(untrusted)?;
    if projection.conversation_anchor_id != expected_anchor
        || projection.context_revision <= expected_revision
        || projection.first_turn_sequence != expected_first
        || projection.omit_supplemental_context != expected_omit
    {
        return Err(untrusted());
    }
    project_conversation_context(projection)
}

fn project_conversation_context(
    input: crate::generated::LocalAppAgentConversationContextProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if input.conversation_anchor_id.is_empty()
        || input.conversation_anchor_id.len() > 512
        || input.conversation_anchor_id.trim() != input.conversation_anchor_id
        || input.context_revision == 0
        || input.first_turn_sequence > input.committed_turn_count
        || (input.busy && input.can_update)
        || input
            .suggested_first_turn_sequence
            .is_some_and(|v| v > input.committed_turn_count || v < input.first_turn_sequence)
    {
        return Err(untrusted());
    }
    Ok(json!({
        "conversationAnchorId": input.conversation_anchor_id,
        "contextRevision": input.context_revision.to_string(),
        "firstTurnSequence": input.first_turn_sequence.to_string(),
        "omitSupplementalContext": input.omit_supplemental_context,
        "committedTurnCount": input.committed_turn_count.to_string(),
        "suggestedFirstTurnSequence": input.suggested_first_turn_sequence.map(|v| v.to_string()),
        "busy": input.busy,
        "canUpdate": input.can_update,
    }))
}

pub(super) async fn manager_snapshot(
    channel: Channel,
    request: LocalAppAgentManagerSnapshotRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    if request
        .conversation_anchor_id
        .as_deref()
        .is_some_and(|value| value.is_empty() || value.len() > 512 || value.trim() != value)
    {
        return Err(invalid_payload());
    }
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .get_local_app_agent_manager_snapshot(GetLocalAppAgentManagerSnapshotRequest {
            agent_handle: request.agent_handle,
            conversation_anchor_id: request.conversation_anchor_id,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_manager_snapshot(response.snapshot.ok_or_else(untrusted)?)
}

fn project_manager_snapshot(
    snapshot: crate::generated::LocalAppAgentManagerSnapshot,
) -> Result<JsonValue, LocalAppOperationError> {
    if snapshot.status_text.len() > 2048 || snapshot.current_emotion.len() > 256 {
        return Err(untrusted());
    }
    let action_availability = project_manager_action_availability(snapshot.action_availability)?;
    Ok(json!({
        "life":super::proactive_control::life(snapshot.life.ok_or_else(untrusted)?)?,
        "lifecycleStatus": project_lifecycle_status(snapshot.lifecycle_status)?,
        "executionState": project_execution_state(snapshot.execution_state)?,
        "statusText": snapshot.status_text,
        "currentEmotion": snapshot.current_emotion,
        "source": snapshot.source.map(project_manager_source).transpose()?,
        "context": snapshot.context.map(project_manager_context).transpose()?,
        "actionAvailability": action_availability,
        "conversationContext": snapshot.conversation_context.map(project_conversation_context).transpose()?,
    }))
}

fn project_manager_action_availability(
    rows: Vec<crate::generated::LocalAppAgentManagerActionAvailability>,
) -> Result<JsonValue, LocalAppOperationError> {
    if rows.len() != 11 {
        return Err(untrusted());
    }
    let mut projected = JsonMap::new();
    for row in rows {
        let action = match LocalAppAgentManagerProductAction::try_from(row.action)
            .map_err(|_| untrusted())?
        {
            LocalAppAgentManagerProductAction::SharedAiConfigRead => "getSharedAIConfig",
            LocalAppAgentManagerProductAction::SharedAiConfigWrite => "overwriteSharedAIConfig",
            LocalAppAgentManagerProductAction::AutonomyRead => "readAutonomy",
            LocalAppAgentManagerProductAction::AutonomyWrite => "updateAutonomy",
            LocalAppAgentManagerProductAction::MemoryInspect => "inspectMemory",
            LocalAppAgentManagerProductAction::MemoryCorrect => "correctMemory",
            LocalAppAgentManagerProductAction::MemoryForget => "forgetMemory",
            LocalAppAgentManagerProductAction::MemorySwitch => "switchMemory",
            LocalAppAgentManagerProductAction::MemoryDelete => "deleteAllMemory",
            LocalAppAgentManagerProductAction::AppearanceCommit => "replaceAppearance",
            LocalAppAgentManagerProductAction::AppearanceRestore => "restorePreviousAppearance",
            LocalAppAgentManagerProductAction::Unspecified => return Err(untrusted()),
        };
        if projected.contains_key(action) {
            return Err(untrusted());
        }
        let state = LocalAppAgentManagerActionAvailabilityState::try_from(row.state)
            .map_err(|_| untrusted())?;
        let reason = LocalAppAgentManagerActionUnavailableReason::try_from(row.reason)
            .map_err(|_| untrusted())?;
        let value = match state {
            LocalAppAgentManagerActionAvailabilityState::Available => {
                if reason != LocalAppAgentManagerActionUnavailableReason::None {
                    return Err(untrusted());
                }
                json!({ "state": "available", "reason": null })
            }
            LocalAppAgentManagerActionAvailabilityState::Unavailable => {
                let reason = match reason {
                    LocalAppAgentManagerActionUnavailableReason::OperationUnavailable => {
                        "operation-unavailable"
                    }
                    LocalAppAgentManagerActionUnavailableReason::OwnerUnavailable => {
                        "owner-unavailable"
                    }
                    LocalAppAgentManagerActionUnavailableReason::MemoryDisabled => {
                        "memory-disabled"
                    }
                    LocalAppAgentManagerActionUnavailableReason::MemoryAdoptionRequired => {
                        "memory-adoption-required"
                    }
                    LocalAppAgentManagerActionUnavailableReason::PreviousPresentationUnavailable => {
                        "previous-presentation-unavailable"
                    }
                    LocalAppAgentManagerActionUnavailableReason::None
                    | LocalAppAgentManagerActionUnavailableReason::Unspecified => {
                        return Err(untrusted())
                    }
                };
                json!({ "state": "unavailable", "reason": reason })
            }
            LocalAppAgentManagerActionAvailabilityState::Unspecified => return Err(untrusted()),
        };
        projected.insert(action.to_string(), value);
    }
    if projected.len() != 11 {
        return Err(untrusted());
    }
    Ok(JsonValue::Object(projected))
}

fn project_manager_source(
    source: crate::generated::LocalAppAgentManagerSourceProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if source.coverage_sections.len() > 32 {
        return Err(untrusted());
    }
    let coverage_sections = source
        .coverage_sections
        .into_iter()
        .map(|row| {
            Ok(json!({
                "section": project_source_coverage_section(row.section)?,
                "state": project_source_coverage_state(row.state)?,
                "requiredCount": row.required_count,
                "resolvedCount": row.resolved_count,
                "omittedCount": row.omitted_count,
            }))
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    Ok(json!({
        "ready": source.ready,
        "state": project_source_state(source.state)?,
        "reasonCode": project_context_reason(source.reason_code)?,
        "capturedAt": source.captured_at.map(project_timestamp),
        "coverageSections": coverage_sections,
        "lorebookReady": source.lorebook_ready,
        "lorebookItemCount": source.lorebook_item_count,
        "lorebookEstimatedTokens": source.lorebook_estimated_tokens.to_string(),
    }))
}

fn project_manager_context(
    context: crate::generated::LocalAppAgentManagerContextProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if context.lanes.len() > 32 || context.truncation.len() > 16 {
        return Err(untrusted());
    }
    let lanes = context
        .lanes
        .into_iter()
        .map(|lane| {
            Ok(json!({
                "laneId": project_context_lane_id(lane.lane_id)?,
                "state": project_context_lane_state(lane.state)?,
                "includedItemCount": lane.included_item_count,
                "omittedItemCount": lane.omitted_item_count,
                "truncatedItemCount": lane.truncated_item_count,
                "allocatedTokens": lane.allocated_tokens.to_string(),
                "usedTokens": lane.used_tokens.to_string(),
            }))
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let truncation = context
        .truncation
        .into_iter()
        .map(|row| {
            Ok(json!({
                "reason": project_context_truncation_reason(row.reason)?,
                "omittedItemCount": row.omitted_item_count,
                "truncatedItemCount": row.truncated_item_count,
            }))
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    Ok(json!({
        "ready": context.ready,
        "state": project_context_state(context.state)?,
        "reasonCode": project_context_reason(context.reason_code)?,
        "lanes": lanes,
        "inputBudgetTokens": context.input_budget_tokens.to_string(),
        "usedTokens": context.used_tokens.to_string(),
        "requiredInputTokens": context.required_input_tokens.to_string(),
        "requiredContextWindowTokens": context.required_context_window_tokens.to_string(),
        "truncation": truncation,
        "transcriptTurnCount": context.transcript_turn_count,
        "memoryItemCount": context.memory_item_count,
        "mediaCount": context.media_count,
        "toolCount": context.tool_count,
        "sourceAdapterStatus": project_source_cognition_status(context.source_adapter_status)?,
        "sourceSelectionStatus": project_source_cognition_status(context.source_selection_status)?,
        "conversationSummaryStatus": project_conversation_summary_status(context.conversation_summary_status)?,
        "privateRecallCount": context.private_recall_count,
    }))
}

fn project_lifecycle_status(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentLifecycleStatus::try_from(value).map_err(|_| untrusted())? {
            AgentLifecycleStatus::Initializing => "initializing",
            AgentLifecycleStatus::Active => "active",
            AgentLifecycleStatus::Suspended => "suspended",
            AgentLifecycleStatus::Terminating => "terminating",
            AgentLifecycleStatus::Terminated => "terminated",
            AgentLifecycleStatus::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_execution_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentExecutionState::try_from(value).map_err(|_| untrusted())? {
            AgentExecutionState::Idle => "idle",
            AgentExecutionState::ChatActive => "chat-active",
            AgentExecutionState::LifePending => "life-pending",
            AgentExecutionState::LifeRunning => "life-running",
            AgentExecutionState::Suspended => "suspended",
            AgentExecutionState::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_source_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentLocalSourceContextState::try_from(value).map_err(|_| untrusted())? {
            AgentLocalSourceContextState::NotMaterialized => "not_materialized",
            AgentLocalSourceContextState::Validating => "validating",
            AgentLocalSourceContextState::Ready => "ready",
            AgentLocalSourceContextState::Invalid => "invalid",
            AgentLocalSourceContextState::Deleted => "deleted",
            AgentLocalSourceContextState::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_context_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentTurnContextState::try_from(value).map_err(|_| untrusted())? {
            AgentTurnContextState::NotComposed => "not_composed",
            AgentTurnContextState::Ready => "ready",
            AgentTurnContextState::ContextCapacityExceeded => "context_capacity_exceeded",
            AgentTurnContextState::Invalid => "invalid",
            AgentTurnContextState::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_context_reason(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentContextProjectionReasonCode::try_from(value).map_err(|_| untrusted())? {
            AgentContextProjectionReasonCode::None => "none",
            AgentContextProjectionReasonCode::SourceNotMaterialized => "source_not_materialized",
            AgentContextProjectionReasonCode::SourceValidationPending => {
                "source_validation_pending"
            }
            AgentContextProjectionReasonCode::SourceSnapshotInvalid => "source_snapshot_invalid",
            AgentContextProjectionReasonCode::ContextNotComposed => "context_not_composed",
            AgentContextProjectionReasonCode::ContextCapacityExceeded => {
                "context_capacity_exceeded"
            }
            AgentContextProjectionReasonCode::ContextManifestInvalid => "context_manifest_invalid",
            AgentContextProjectionReasonCode::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_source_coverage_section(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentLocalSourceCoverageSection::try_from(value).map_err(|_| untrusted())? {
            AgentLocalSourceCoverageSection::Identity => "identity",
            AgentLocalSourceCoverageSection::Presentation => "presentation",
            AgentLocalSourceCoverageSection::Biography => "biography",
            AgentLocalSourceCoverageSection::Psychology => "psychology",
            AgentLocalSourceCoverageSection::Knowledge => "knowledge",
            AgentLocalSourceCoverageSection::Relationships => "relationships",
            AgentLocalSourceCoverageSection::Capabilities => "capabilities",
            AgentLocalSourceCoverageSection::InteractionProfile => "interaction_profile",
            AgentLocalSourceCoverageSection::Assets => "assets",
            AgentLocalSourceCoverageSection::Authoring => "authoring",
            AgentLocalSourceCoverageSection::WorldCore => "world_core",
            AgentLocalSourceCoverageSection::BoundEntity => "bound_entity",
            AgentLocalSourceCoverageSection::DependencyClosure => "dependency_closure",
            AgentLocalSourceCoverageSection::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_source_coverage_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentLocalSourceCoverageState::try_from(value).map_err(|_| untrusted())? {
            AgentLocalSourceCoverageState::Complete => "complete",
            AgentLocalSourceCoverageState::NotApplicable => "not_applicable",
            AgentLocalSourceCoverageState::OptionalOmitted => "optional_omitted",
            AgentLocalSourceCoverageState::Invalid => "invalid",
            AgentLocalSourceCoverageState::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_context_lane_id(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentTurnContextLaneId::try_from(value).map_err(|_| untrusted())? {
            AgentTurnContextLaneId::RuntimePolicy => "runtime_policy",
            AgentTurnContextLaneId::OutputContract => "output_contract",
            AgentTurnContextLaneId::SourceIdentity => "source_identity",
            AgentTurnContextLaneId::SourceBehavior => "source_behavior",
            AgentTurnContextLaneId::WorldContext => "world_context",
            AgentTurnContextLaneId::RelationshipContext => "relationship_context",
            AgentTurnContextLaneId::SourceKnowledge => "source_knowledge",
            AgentTurnContextLaneId::CanonicalMemory => "canonical_memory",
            AgentTurnContextLaneId::ConversationHistory => "conversation_history",
            AgentTurnContextLaneId::CapabilityContext => "capability_context",
            AgentTurnContextLaneId::CurrentUserTurn => "current_user_turn",
            AgentTurnContextLaneId::CognitionSource => "cognition_source",
            AgentTurnContextLaneId::ConversationSummary => "conversation_summary",
            AgentTurnContextLaneId::PrivateRecall => "private_recall",
            AgentTurnContextLaneId::AppWork => "app_work",
            AgentTurnContextLaneId::LifeContext => "life_context",
            AgentTurnContextLaneId::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_context_lane_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentTurnContextLaneState::try_from(value).map_err(|_| untrusted())? {
            AgentTurnContextLaneState::Included => "included",
            AgentTurnContextLaneState::Empty => "empty",
            AgentTurnContextLaneState::Omitted => "omitted",
            AgentTurnContextLaneState::Truncated => "truncated",
            AgentTurnContextLaneState::Invalid => "invalid",
            AgentTurnContextLaneState::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_context_truncation_reason(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentTurnContextTruncationReason::try_from(value).map_err(|_| untrusted())? {
            AgentTurnContextTruncationReason::None => "none",
            AgentTurnContextTruncationReason::InputBudgetExhausted => "input_budget_exhausted",
            AgentTurnContextTruncationReason::OptionalContentOmitted => "optional_content_omitted",
            AgentTurnContextTruncationReason::ContextCapacityExceeded => {
                "context_capacity_exceeded"
            }
            AgentTurnContextTruncationReason::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_source_cognition_status(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentSourceCognitionStatus::try_from(value).map_err(|_| untrusted())? {
            AgentSourceCognitionStatus::Unconfigured => "unconfigured",
            AgentSourceCognitionStatus::Building => "building",
            AgentSourceCognitionStatus::Ready => "ready",
            AgentSourceCognitionStatus::Unavailable => "unavailable",
            AgentSourceCognitionStatus::Failure => "failure",
            AgentSourceCognitionStatus::NoHits => "no_hits",
            AgentSourceCognitionStatus::NoResult => "no_result",
            AgentSourceCognitionStatus::Unspecified => return Err(untrusted()),
        },
    )
}

fn project_conversation_summary_status(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentConversationSummaryStatus::try_from(value).map_err(|_| untrusted())? {
            AgentConversationSummaryStatus::Absent => "absent",
            AgentConversationSummaryStatus::Ready => "ready",
            AgentConversationSummaryStatus::Failed => "failed",
            AgentConversationSummaryStatus::Omitted => "omitted",
            AgentConversationSummaryStatus::Unavailable => "unavailable",
            AgentConversationSummaryStatus::Unspecified => return Err(untrusted()),
        },
    )
}

pub(super) async fn autonomy_snapshot(
    channel: Channel,
    request: LocalAppAgentHandleRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .get_local_app_agent_autonomy_snapshot(GetLocalAppAgentAutonomySnapshotRequest {
            agent_handle: request.agent_handle,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_autonomy(response.projection.ok_or_else(untrusted)?)
}

pub(super) async fn update_autonomy(
    channel: Channel,
    request: LocalAppAgentUpdateAutonomyRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    if request.expected_autonomy_revision == 0 {
        return Err(invalid_payload());
    }
    let intent = parse_autonomy_intent(request.intent)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .update_local_app_agent_autonomy(UpdateLocalAppAgentAutonomyRequest {
            agent_handle: request.agent_handle,
            expected_autonomy_revision: request.expected_autonomy_revision,
            intent: Some(intent),
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_autonomy(response.projection.ok_or_else(untrusted)?)
}

pub(super) async fn presentation_snapshot(
    channel: Channel,
    request: LocalAppAgentHandleRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .get_local_app_agent_presentation_snapshot(GetLocalAppAgentPresentationSnapshotRequest {
            agent_handle: request.agent_handle,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_presentation(response.projection.ok_or_else(untrusted)?)
}

pub(super) async fn presentation_read_asset(
    channel: Channel,
    request: LocalAppAgentPresentationAssetReadRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    if request.asset_ref.is_empty()
        || request.asset_ref.len() > 512
        || request.asset_ref.trim() != request.asset_ref
    {
        return Err(invalid_payload());
    }
    let mut frames = crate::grpc_limits::runtime_agent_client(channel)
        .get_agent_presentation_asset(GetAgentPresentationAssetRequest {
            asset_ref: request.asset_ref.clone(),
            agent_handle: request.agent_handle,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let Some(ReadPayload::Metadata(metadata)) = frames
        .message()
        .await
        .map_err(local_app_error_from_status)?
        .and_then(|frame| frame.payload)
    else {
        return Err(untrusted());
    };
    let role = AgentPresentationAssetRole::try_from(metadata.role).map_err(|_| untrusted())?;
    if !matches!(
        role,
        AgentPresentationAssetRole::Avatar
            | AgentPresentationAssetRole::Motion
            | AgentPresentationAssetRole::Background
            | AgentPresentationAssetRole::ResourcePack
    ) || metadata.asset_ref != request.asset_ref
        || metadata.byte_length == 0
        || metadata.byte_length > asset_limit(role) as u64
    {
        return Err(untrusted());
    }
    let mut content = Vec::with_capacity(metadata.byte_length as usize);
    while let Some(frame) = frames
        .message()
        .await
        .map_err(local_app_error_from_status)?
    {
        let Some(ReadPayload::Chunk(chunk)) = frame.payload else {
            return Err(untrusted());
        };
        if chunk.is_empty()
            || chunk.len() > CHUNK_BYTES
            || content.len() + chunk.len() > metadata.byte_length as usize
        {
            return Err(untrusted());
        }
        content.extend_from_slice(&chunk);
    }
    if content.len() != metadata.byte_length as usize
        || crate::harness_security::sha256_hex(&content) != metadata.sha256
    {
        return Err(untrusted());
    }
    project_presentation_asset(metadata, role, &content)
}

const CHUNK_BYTES: usize = 1024 * 1024;

fn asset_limit(role: AgentPresentationAssetRole) -> usize {
    match role {
        AgentPresentationAssetRole::Avatar => 64 * CHUNK_BYTES,
        AgentPresentationAssetRole::Background | AgentPresentationAssetRole::Motion => {
            16 * CHUNK_BYTES
        }
        AgentPresentationAssetRole::ResourcePack => 2 * CHUNK_BYTES,
        _ => 0,
    }
}

fn project_presentation_asset(
    response: AgentPresentationAssetMetadata,
    role: AgentPresentationAssetRole,
    content: &[u8],
) -> Result<JsonValue, LocalAppOperationError> {
    if response.file_name.is_empty() || response.media_type.is_empty() {
        return Err(untrusted());
    }
    if role == AgentPresentationAssetRole::Motion {
        if response.content_format != AgentPresentationFormat::Vrma as i32
            || response.media_type != "model/gltf-binary"
        {
            return Err(untrusted());
        }
        return Ok(json!({
            "assetRef": response.asset_ref,
            "role": "motion",
            "fileName": response.file_name,
            "mediaType": response.media_type,
            "content": base64_bytes_output(content),
            "sha256": response.sha256,
        }));
    }
    if role == AgentPresentationAssetRole::Background {
        if !matches!(response.media_type.as_str(), "image/png" | "image/jpeg") {
            return Err(untrusted());
        }
        return Ok(
            json!({ "assetRef": response.asset_ref, "role": "background", "fileName": response.file_name,
            "mediaType": response.media_type, "content": base64_bytes_output(content), "sha256": response.sha256 }),
        );
    }
    if role == AgentPresentationAssetRole::ResourcePack {
        if response.content_format != AgentPresentationFormat::Unspecified as i32
            || response.media_type != RESOURCE_PACK_MEDIA_TYPE
            || !response
                .file_name
                .to_ascii_lowercase()
                .ends_with(".nimipack")
        {
            return Err(untrusted());
        }
        return Ok(json!({
            "assetRef": response.asset_ref,
            "role": "resource-pack",
            "fileName": response.file_name,
            "mediaType": response.media_type,
            "content": base64_bytes_output(content),
            "sha256": response.sha256,
        }));
    }
    Ok(json!({
        "assetRef": response.asset_ref,
        "role": "avatar",
        "contentFormat": project_content_format(response.content_format)?,
        "fileName": response.file_name,
        "mediaType": response.media_type,
        "content": base64_bytes_output(content),
        "sha256": response.sha256,
    }))
}

pub(super) async fn commit_presentation(
    channel: Channel,
    request: LocalAppAgentCommitPresentationRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let imported_assets = parse_presentation_assets(request.imported_assets)?;
    let intent = parse_presentation_intent(request.intent, &imported_assets)?;
    let metadata = CommitLocalAppAgentPresentationMetadata {
        agent_handle: request.agent_handle,
        expected_presentation_revision: request.expected_presentation_revision,
        intent: Some(intent),
        imported_assets: imported_assets
            .iter()
            .map(|asset| asset.descriptor.clone())
            .collect(),
    };
    let chunks = imported_assets
        .into_iter()
        .enumerate()
        .flat_map(|(index, asset)| {
            (0..asset.content.len())
                .step_by(CHUNK_BYTES)
                .map(move |offset| {
                    let end = (offset + CHUNK_BYTES).min(asset.content.len());
                    CommitPayload::Chunk(AgentPresentationAssetChunk {
                        asset_index: index as u32,
                        data: asset.content[offset..end].to_vec(),
                    })
                })
        });
    let frames = std::iter::once(CommitPayload::Metadata(metadata))
        .chain(chunks)
        .map(|payload| CommitLocalAppAgentPresentationRequest {
            payload: Some(payload),
        });
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .commit_local_app_agent_presentation(tokio_stream::iter(frames))
        .await;
    let response = response.map_err(local_app_error_from_status)?.into_inner();
    project_presentation(
        response
            .projection
            .ok_or_else(|| untrusted_projection("presentation_projection_missing"))?,
    )
}

pub(super) async fn memory_inspect(
    channel: Channel,
    request: LocalAppAgentMemoryInspectRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    require_memory_page(request.limit, &request.page_token)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .inspect_local_app_agent_memory(InspectLocalAppAgentMemoryRequest {
            agent_handle: request.agent_handle,
            limit: request.limit,
            page_token: request.page_token,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_memory(response.projection.ok_or_else(untrusted)?)
}

pub(super) async fn memory_correct(
    channel: Channel,
    request: LocalAppAgentMemoryCorrectRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .correct_local_app_agent_memory(CorrectLocalAppAgentMemoryRequest {
            agent_handle: request.agent_handle,
            memory_id: request.memory_id,
            corrected_content: request.corrected_content,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_memory_mutation(
        response.outcome,
        response.affected_memory_ids,
        response.projection,
    )
}

pub(super) async fn memory_forget(
    channel: Channel,
    request: LocalAppAgentMemoryForgetRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .forget_local_app_agent_memory(ForgetLocalAppAgentMemoryRequest {
            agent_handle: request.agent_handle,
            memory_ids: request.memory_ids,
            confirmed: request.confirmed,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_memory_mutation(
        response.outcome,
        response.affected_memory_ids,
        response.projection,
    )
}

pub(super) async fn memory_switch(
    channel: Channel,
    request: LocalAppAgentMemorySwitchRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .set_local_app_agent_memory_enabled(SetLocalAppAgentMemoryEnabledRequest {
            agent_handle: request.agent_handle,
            enabled: request.enabled,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_memory_mutation(response.outcome, Vec::new(), response.projection)
}

pub(super) async fn memory_delete(
    channel: Channel,
    request: LocalAppAgentMemoryDeleteRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_agent_handle(&request.agent_handle)?;
    let response = crate::grpc_limits::runtime_agent_client(channel)
        .delete_all_local_app_agent_memory(DeleteAllLocalAppAgentMemoryRequest {
            agent_handle: request.agent_handle,
            confirmed: request.confirmed,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_memory_mutation(
        response.outcome,
        response.affected_memory_ids,
        response.projection,
    )
}

fn project_memory(
    projection: crate::generated::AgentMemoryProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let outcome = project_memory_outcome(projection.outcome)?;
    if !valid_memory_page_token(&projection.next_page_token) {
        return Err(untrusted());
    }
    let next_page_token =
        (!projection.next_page_token.is_empty()).then_some(projection.next_page_token);
    let items = projection.items.into_iter().map(|item| {
        Ok(json!({
            "memoryId": item.memory_id,
            "content": item.content,
            "epistemicStatus": match CognitionMemoryEpistemicStatus::try_from(item.epistemic_status).map_err(|_| untrusted())? {
                CognitionMemoryEpistemicStatus::Explicit => "explicit",
                CognitionMemoryEpistemicStatus::Inferred => "inferred",
                CognitionMemoryEpistemicStatus::Consolidated => "consolidated",
                CognitionMemoryEpistemicStatus::Unspecified => return Err(untrusted()),
            },
            "lifecycle": match CognitionMemoryLifecycle::try_from(item.lifecycle).map_err(|_| untrusted())? {
                CognitionMemoryLifecycle::Current => "current",
                CognitionMemoryLifecycle::Superseded => "superseded",
                CognitionMemoryLifecycle::Conflicted => "conflicted",
                CognitionMemoryLifecycle::Forgotten => return Err(untrusted()),
                CognitionMemoryLifecycle::Unspecified => return Err(untrusted()),
            },
            "occurredAt": item.occurred_at.map(project_timestamp).ok_or_else(untrusted)?,
            "updatedAt": item.updated_at.map(project_timestamp).ok_or_else(untrusted)?,
            "sourceExplanation": item.source_explanation,
        }))
    }).collect::<Result<Vec<JsonValue>, LocalAppOperationError>>()?;
    Ok(json!({
        "outcome": outcome,
        "enabled": projection.enabled,
        "adoptionRequired": projection.adoption_required,
        "items": items,
        "currentCount": projection.current_count,
        "supersededCount": projection.superseded_count,
        "forgottenCount": projection.forgotten_count,
        "nextPageToken": next_page_token,
    }))
}

fn require_memory_page(limit: u32, page_token: &str) -> Result<(), LocalAppOperationError> {
    if !(1..=MAX_MEMORY_PAGE_SIZE).contains(&limit) || !valid_memory_page_token(page_token) {
        return Err(invalid_payload());
    }
    Ok(())
}

fn valid_memory_page_token(value: &str) -> bool {
    value.trim() == value
        && value.len() <= MAX_MEMORY_PAGE_TOKEN_BYTES
        && !value.chars().any(|character| {
            ('\u{0000}'..='\u{001f}').contains(&character) || character == '\u{007f}'
        })
}

fn project_memory_mutation(
    outcome: i32,
    affected_memory_ids: Vec<String>,
    projection: Option<crate::generated::AgentMemoryProjection>,
) -> Result<JsonValue, LocalAppOperationError> {
    Ok(json!({
        "outcome": project_memory_outcome(outcome)?,
        "affectedMemoryIds": affected_memory_ids,
        "projection": project_memory(projection.ok_or_else(untrusted)?)?,
    }))
}

fn project_memory_outcome(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match CognitionMemoryOutcome::try_from(value).map_err(|_| untrusted())? {
            CognitionMemoryOutcome::Unconfigured => "unconfigured",
            CognitionMemoryOutcome::Building => "building",
            CognitionMemoryOutcome::Ready => "ready",
            CognitionMemoryOutcome::NoHits => "no_hits",
            CognitionMemoryOutcome::Unavailable => "unavailable",
            CognitionMemoryOutcome::Failed => "failed",
            CognitionMemoryOutcome::Invalid => "invalid",
            CognitionMemoryOutcome::Pending => "pending",
            CognitionMemoryOutcome::Committed => "committed",
            CognitionMemoryOutcome::Conflict => "conflict",
            CognitionMemoryOutcome::Forgotten => "forgotten",
            CognitionMemoryOutcome::Deleted => "deleted",
            CognitionMemoryOutcome::NoEffect => "no_effect",
            CognitionMemoryOutcome::Admitted => "admitted",
            CognitionMemoryOutcome::Rejected => "rejected",
            _ => return Err(untrusted()),
        },
    )
}

fn project_autonomy(
    projection: LocalAppAgentAutonomyProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if projection.used_tokens_in_window < 0 {
        return Err(untrusted());
    }
    Ok(json!({
        "enabled": projection.enabled,
        "config": projection.config.map(project_autonomy_config).transpose()?,
        "usedTokensInWindow": projection.used_tokens_in_window,
        "windowStartedAt": projection.window_started_at.map(project_timestamp),
        "budgetExhausted": projection.budget_exhausted,
        "suspendedUntil": projection.suspended_until.map(project_timestamp),
        "autonomyRevision": projection.autonomy_revision.to_string(),
    }))
}

fn project_autonomy_config(
    config: LocalAppAgentAutonomyConfig,
) -> Result<JsonValue, LocalAppOperationError> {
    if config.daily_token_budget < 0 || config.max_background_output_tokens < 0 {
        return Err(untrusted());
    }
    let mode = match LocalAppAgentAutonomyMode::try_from(config.mode).map_err(|_| untrusted())? {
        LocalAppAgentAutonomyMode::Off => "off",
        LocalAppAgentAutonomyMode::Low => "low",
        LocalAppAgentAutonomyMode::Medium => "medium",
        LocalAppAgentAutonomyMode::High => "high",
        LocalAppAgentAutonomyMode::Unspecified => return Err(untrusted()),
    };
    Ok(json!({
        "dailyTokenBudget": config.daily_token_budget,
        "maxBackgroundOutputTokens": config.max_background_output_tokens,
        "minPlanningInterval": config.min_planning_interval.map(project_duration),
        "suspendUntil": config.suspend_until.map(project_timestamp),
        "mode": mode,
        "freeContactEnabled":config.free_contact_enabled,
        "maxFreeContactsPerDay":config.max_free_contacts_per_day,
        "quietHours":config.quiet_hours.map(|hours|json!({"timezone":hours.timezone,"startMinute":hours.start_minute,"endMinute":hours.end_minute})),
    }))
}

fn project_presentation(
    projection: LocalAppAgentPresentationProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    Ok(json!({
        "profile": project_optional_presentation_profile(projection.profile)?,
        "previousProfile": project_optional_presentation_profile(projection.previous_profile)?,
        "defaultVoiceReference": projection.default_voice_reference,
        "avatarAutoplay": projection.avatar_autoplay,
        "presentationRevision": projection.presentation_revision.to_string(),
        "resourcePackSelection": project_optional_resource_pack_selection(projection.resource_pack_selection)?,
    }))
}

fn project_optional_resource_pack_selection(
    selection: Option<AgentResourcePackSelection>,
) -> Result<Option<JsonValue>, LocalAppOperationError> {
    let Some(selection) = selection else {
        return Ok(None);
    };
    if selection.asset_ref.is_empty()
        || selection.asset_ref.len() > 512
        || selection.target_id != RESOURCE_PACK_TARGET_ID
        || selection.target_version != RESOURCE_PACK_TARGET_VERSION
    {
        return Err(untrusted_projection("resource_pack_selection_invalid"));
    }
    Ok(Some(json!({
        "assetRef": selection.asset_ref,
        "targetId": selection.target_id,
        "targetVersion": selection.target_version,
    })))
}

fn project_optional_presentation_profile(
    profile: Option<AgentPresentationProfile>,
) -> Result<Option<JsonValue>, LocalAppOperationError> {
    let Some(profile) = profile else {
        return Ok(None);
    };
    project_presentation_profile(profile).map(Some)
}

fn project_presentation_profile(
    profile: AgentPresentationProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    let format = AgentPresentationFormat::try_from(profile.content_format)
        .map_err(|_| untrusted_projection("presentation_format_enum_invalid"))?;
    let content_format = if format == AgentPresentationFormat::Unspecified {
        if !profile.avatar_asset_ref.is_empty() {
            return Err(untrusted_projection(
                "presentation_unspecified_format_with_avatar_asset",
            ));
        }
        JsonValue::Null
    } else {
        json!(project_content_format(profile.content_format)
            .map_err(|_| { untrusted_projection("presentation_format_projection_invalid") })?)
    };
    let mut result = json!({
        "contentFormat": content_format,
        "avatarAssetRef": profile.avatar_asset_ref,
        "motionAssetRef": profile.motion_asset_ref,
        "workRevision": profile.work_revision.to_string(),
        "expressionProfileRef": profile.expression_profile_ref,
        "idlePreset": profile.idle_preset,
        "interactionPolicyRef": profile.interaction_policy_ref,
        "defaultVoiceReference": profile.default_voice_reference,
        "avatarAutoplay": profile.avatar_autoplay,
        "backgroundAssetRef": profile.background_asset_ref,
        "revision": profile.revision.to_string(),
    });
    if let Some(target) = profile.preset_voice_target {
        if !profile
            .default_voice_reference
            .strip_prefix("preset_voice_id:")
            .is_some_and(|id| !id.is_empty() && id.trim() == id)
            || [&target.provider, &target.wire_dialect, &target.model_id]
                .iter()
                .any(|v| {
                    v.trim() != v.as_str()
                        || v.is_empty()
                        || v.len() > 512
                        || v.chars().any(char::is_control)
                })
        {
            return Err(untrusted_projection(
                "presentation_preset_voice_target_invalid",
            ));
        }
        result["presetVoiceTarget"] = json!({
            "provider": target.provider,
            "wireDialect": target.wire_dialect,
            "modelId": target.model_id,
        });
    }
    Ok(result)
}

fn untrusted_projection(stage: &'static str) -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceUntrusted, false)
        .with_reason_metadata(BTreeMap::from([(
            "diagnostic_stage".to_string(),
            stage.to_string(),
        )]))
}

fn project_content_format(value: i32) -> Result<&'static str, LocalAppOperationError> {
    Ok(
        match AgentPresentationFormat::try_from(value).map_err(|_| untrusted())? {
            AgentPresentationFormat::Glb => "glb",
            AgentPresentationFormat::Vrm => "vrm",
            AgentPresentationFormat::Live2d => "live2d",
            AgentPresentationFormat::Image => "image",
            AgentPresentationFormat::Vrma | AgentPresentationFormat::Unspecified => {
                return Err(untrusted())
            }
        },
    )
}

fn project_timestamp(value: prost_types::Timestamp) -> JsonValue {
    json!({"seconds": value.seconds.to_string(), "nanos": value.nanos})
}

fn project_duration(value: prost_types::Duration) -> JsonValue {
    json!({"seconds": value.seconds.to_string(), "nanos": value.nanos})
}

fn parse_autonomy_intent(
    value: JsonValue,
) -> Result<LocalAppAgentAutonomyIntent, LocalAppOperationError> {
    let object = allowed_object(&value, &["enabled", "config"])?;
    let enabled = match object.get("enabled") {
        Some(JsonValue::Bool(value)) => Some(*value),
        None => None,
        _ => return Err(invalid_payload()),
    };
    let config = match object.get("config") {
        Some(JsonValue::Object(_)) => Some(parse_autonomy_config(
            object.get("config").expect("present"),
        )?),
        None => None,
        _ => return Err(invalid_payload()),
    };
    if enabled.is_none() && config.is_none() {
        return Err(invalid_payload());
    }
    Ok(LocalAppAgentAutonomyIntent { enabled, config })
}

fn parse_autonomy_config(
    value: &JsonValue,
) -> Result<LocalAppAgentAutonomyConfig, LocalAppOperationError> {
    let object = allowed_object(
        value,
        &[
            "dailyTokenBudget",
            "maxBackgroundOutputTokens",
            "minPlanningInterval",
            "suspendUntil",
            "mode",
            "freeContactEnabled",
            "quietHours",
            "maxFreeContactsPerDay",
        ],
    )?;
    let mode = match text(object, "mode")? {
        "off" => LocalAppAgentAutonomyMode::Off,
        "low" => LocalAppAgentAutonomyMode::Low,
        "medium" => LocalAppAgentAutonomyMode::Medium,
        "high" => LocalAppAgentAutonomyMode::High,
        _ => return Err(invalid_payload()),
    };
    Ok(LocalAppAgentAutonomyConfig {
        daily_token_budget: integer(object, "dailyTokenBudget")?,
        max_background_output_tokens: integer(object, "maxBackgroundOutputTokens")?,
        min_planning_interval: optional_duration(object.get("minPlanningInterval"))?,
        suspend_until: optional_timestamp(object.get("suspendUntil"))?,
        mode: mode as i32,
        free_contact_enabled: object
            .get("freeContactEnabled")
            .and_then(JsonValue::as_bool)
            .ok_or_else(invalid_payload)?,
        max_free_contacts_per_day: integer(object, "maxFreeContactsPerDay")?
            .try_into()
            .map_err(|_| invalid_payload())?,
        quiet_hours: parse_quiet_hours(object.get("quietHours"))?,
    })
}

fn parse_quiet_hours(
    value: Option<&JsonValue>,
) -> Result<Option<crate::generated::AgentContactQuietHours>, LocalAppOperationError> {
    let Some(value) = value.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let row = allowed_object(value, &["timezone", "startMinute", "endMinute"])?;
    let timezone = text(row, "timezone")?.to_owned();
    let start = integer(row, "startMinute")?;
    let end = integer(row, "endMinute")?;
    if timezone.is_empty()
        || timezone.len() > 128
        || !(0..1440).contains(&start)
        || !(0..1440).contains(&end)
        || start == end
    {
        return Err(invalid_payload());
    }
    Ok(Some(crate::generated::AgentContactQuietHours {
        timezone,
        start_minute: start as u32,
        end_minute: end as u32,
    }))
}

fn parse_presentation_intent(
    value: JsonValue,
    imported_assets: &[PresentationImport],
) -> Result<LocalAppAgentPresentationIntent, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    if object.contains_key("selectImportedResourcePack") {
        if object.len() != 1
            || object
                .get("selectImportedResourcePack")
                .and_then(JsonValue::as_bool)
                != Some(true)
            || imported_assets.len() != 1
            || imported_assets[0].descriptor.role != AgentPresentationAssetRole::ResourcePack as i32
        {
            return Err(invalid_payload());
        }
        return Ok(LocalAppAgentPresentationIntent {
            patch: None,
            select_imported_resource_pack: true,
            clear_resource_pack_selection: false,
        });
    }
    if object.contains_key("clearResourcePackSelection") {
        if object.len() != 1
            || object
                .get("clearResourcePackSelection")
                .and_then(JsonValue::as_bool)
                != Some(true)
            || !imported_assets.is_empty()
        {
            return Err(invalid_payload());
        }
        return Ok(LocalAppAgentPresentationIntent {
            patch: None,
            select_imported_resource_pack: false,
            clear_resource_pack_selection: true,
        });
    }
    let allowed = [
        "contentFormat",
        "avatarAssetRef",
        "motionAssetRef",
        "expressionProfileRef",
        "idlePreset",
        "interactionPolicyRef",
        "defaultVoiceReference",
        "expectedPresetConfigRevision",
        "avatarAutoplay",
        "backgroundAssetRef",
    ];
    if (object.is_empty() && imported_assets.is_empty())
        || object.keys().any(|key| !allowed.contains(&key.as_str()))
        || imported_assets
            .iter()
            .any(|asset| asset.descriptor.role == AgentPresentationAssetRole::ResourcePack as i32)
    {
        return Err(invalid_payload());
    }
    let content_format = match object.get("contentFormat") {
        None => None,
        Some(value) => Some(match value.as_str().ok_or_else(invalid_payload)? {
            "glb" => AgentPresentationFormat::Glb as i32,
            "vrm" => AgentPresentationFormat::Vrm as i32,
            "live2d" => AgentPresentationFormat::Live2d as i32,
            "image" => AgentPresentationFormat::Image as i32,
            _ => return Err(invalid_payload()),
        }),
    };
    let avatar_autoplay = match object.get("avatarAutoplay") {
        None => None,
        Some(value) => Some(value.as_bool().ok_or_else(invalid_payload)?),
    };
    let default_voice_reference = optional_patch_text(object, "defaultVoiceReference")?;
    let expected_preset_config_revision =
        optional_patch_text(object, "expectedPresetConfigRevision")?;
    if let Some(value) = &expected_preset_config_revision {
        if !value
            .parse::<u64>()
            .is_ok_and(|n| n > 0 && n.to_string() == *value)
            || !default_voice_reference
                .as_deref()
                .and_then(|v| v.strip_prefix("preset_voice_id:"))
                .is_some_and(|id| {
                    !id.is_empty() && id.trim() == id && !id.chars().any(char::is_control)
                })
        {
            return Err(invalid_payload());
        }
    }
    Ok(LocalAppAgentPresentationIntent {
        patch: Some(AgentPresentationProfilePatch {
            content_format,
            avatar_asset_ref: optional_patch_text(object, "avatarAssetRef")?,
            motion_asset_ref: optional_patch_text(object, "motionAssetRef")?,
            expression_profile_ref: optional_patch_text(object, "expressionProfileRef")?,
            idle_preset: optional_patch_text(object, "idlePreset")?,
            interaction_policy_ref: optional_patch_text(object, "interactionPolicyRef")?,
            default_voice_reference,
            expected_preset_config_revision,
            avatar_autoplay,
            background_asset_ref: optional_patch_text(object, "backgroundAssetRef")?,
        }),
        select_imported_resource_pack: false,
        clear_resource_pack_selection: false,
    })
}

fn optional_patch_text(
    object: &JsonMap<String, JsonValue>,
    key: &str,
) -> Result<Option<String>, LocalAppOperationError> {
    match object.get(key) {
        None => Ok(None),
        Some(value) => {
            let text = value.as_str().ok_or_else(invalid_payload)?;
            if text.trim() != text || text.len() > 512 {
                return Err(invalid_payload());
            }
            Ok(Some(text.to_string()))
        }
    }
}

struct PresentationImport {
    descriptor: AgentPresentationAssetDescriptor,
    content: Vec<u8>,
}

fn parse_presentation_assets(
    values: Vec<LocalAppAgentPresentationAssetInput>,
) -> Result<Vec<PresentationImport>, LocalAppOperationError> {
    if values.len() > 3 {
        return Err(invalid_payload());
    }
    let mut seen = std::collections::HashSet::new();
    values
        .into_iter()
        .map(|asset| {
            let role = match asset.role.as_str() {
                "avatar" => AgentPresentationAssetRole::Avatar,
                "motion" => AgentPresentationAssetRole::Motion,
                "background" => AgentPresentationAssetRole::Background,
                "resource-pack" => AgentPresentationAssetRole::ResourcePack,
                _ => return Err(invalid_payload()),
            };
            let content_limit = asset_limit(role);
            if !seen.insert(role) || asset.content.is_empty() || asset.content.len() > content_limit
            {
                return Err(invalid_payload());
            }
            Ok(PresentationImport {
                descriptor: AgentPresentationAssetDescriptor {
                    role: role as i32,
                    file_name: presentation_asset_text(asset.file_name)?,
                    media_type: presentation_asset_text(asset.media_type)?,
                    byte_length: asset.content.len() as u64,
                    sha256: presentation_asset_text(asset.sha256)?,
                },
                content: asset.content,
            })
        })
        .collect()
}

fn presentation_asset_text(value: String) -> Result<String, LocalAppOperationError> {
    if value.is_empty() || value.trim() != value || value.len() > 512 {
        return Err(invalid_payload());
    }
    Ok(value)
}

fn require_agent_handle(value: &str) -> Result<(), LocalAppOperationError> {
    if value.len() != AGENT_HANDLE_PREFIX.len() + AGENT_HANDLE_SUFFIX_BYTES
        || !value.starts_with(AGENT_HANDLE_PREFIX)
        || !value
            .bytes()
            .skip(AGENT_HANDLE_PREFIX.len())
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn allowed_object<'a>(
    value: &'a JsonValue,
    keys: &[&str],
) -> Result<&'a JsonMap<String, JsonValue>, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    if object.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(invalid_payload());
    }
    Ok(object)
}

fn exact_object<'a>(
    value: &'a JsonValue,
    keys: &[&str],
) -> Result<&'a JsonMap<String, JsonValue>, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    if object.len() != keys.len() || keys.iter().any(|key| !object.contains_key(*key)) {
        return Err(invalid_payload());
    }
    Ok(object)
}

fn text<'a>(
    object: &'a JsonMap<String, JsonValue>,
    key: &str,
) -> Result<&'a str, LocalAppOperationError> {
    let value = optional_text(object, key)?;
    if value.is_empty() {
        return Err(invalid_payload());
    }
    Ok(value)
}

fn optional_text<'a>(
    object: &'a JsonMap<String, JsonValue>,
    key: &str,
) -> Result<&'a str, LocalAppOperationError> {
    let value = object
        .get(key)
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?;
    if value.trim() != value || value.len() > 512 {
        return Err(invalid_payload());
    }
    Ok(value)
}

fn integer(object: &JsonMap<String, JsonValue>, key: &str) -> Result<i64, LocalAppOperationError> {
    object
        .get(key)
        .and_then(JsonValue::as_i64)
        .filter(|value| *value >= 0)
        .ok_or_else(invalid_payload)
}

fn optional_timestamp(
    value: Option<&JsonValue>,
) -> Result<Option<prost_types::Timestamp>, LocalAppOperationError> {
    match value {
        None => Ok(None),
        Some(value) => parse_seconds_nanos(value)
            .map(|(seconds, nanos)| Some(prost_types::Timestamp { seconds, nanos })),
    }
}

fn optional_duration(
    value: Option<&JsonValue>,
) -> Result<Option<prost_types::Duration>, LocalAppOperationError> {
    match value {
        None => Ok(None),
        Some(value) => parse_seconds_nanos(value)
            .map(|(seconds, nanos)| Some(prost_types::Duration { seconds, nanos })),
    }
}

fn parse_seconds_nanos(value: &JsonValue) -> Result<(i64, i32), LocalAppOperationError> {
    let object = exact_object(value, &["seconds", "nanos"])?;
    let seconds = object
        .get("seconds")
        .and_then(JsonValue::as_str)
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(invalid_payload)?;
    let nanos = object
        .get("nanos")
        .and_then(JsonValue::as_i64)
        .and_then(|value| i32::try_from(value).ok())
        .filter(|value| (0..1_000_000_000).contains(value))
        .ok_or_else(invalid_payload)?;
    Ok((seconds, nanos))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "scripts/test-presentation-stream-interop.mjs supplies the Go peer"]
    async fn presentation_interop_roundtrip() {
        use crate::desktop_unary::{invoke_first_party, DesktopFirstPartyProfile};
        use base64::Engine;
        use prost::Message;
        let channel = tonic::transport::Endpoint::from_shared(format!(
            "http://{}",
            std::env::var("NIMI_TEST_PRESENTATION_ADDRESS").unwrap()
        ))
        .unwrap()
        .connect()
        .await
        .unwrap();
        let handle = std::env::var("NIMI_TEST_PRESENTATION_HANDLE").unwrap();
        let snapshot_method =
            "/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentPresentationSnapshot";
        let too_large = GetLocalAppAgentPresentationSnapshotRequest {
            agent_handle: "x".repeat(2 * CHUNK_BYTES),
        }
        .encode_to_vec();
        let error = invoke_first_party(
            channel.clone(),
            DesktopFirstPartyProfile::Account,
            snapshot_method,
            too_large,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(error.reason_code(), "resource-exhausted");
        assert!(!error.retryable());
        let snapshot = invoke_first_party(
            channel.clone(),
            DesktopFirstPartyProfile::Account,
            snapshot_method,
            GetLocalAppAgentPresentationSnapshotRequest {
                agent_handle: handle.clone(),
            }
            .encode_to_vec(),
            None,
        )
        .await
        .unwrap();
        let mut revision = crate::generated::LocalAppAgentPresentationSnapshotResponse::decode(
            snapshot.as_slice(),
        )
        .unwrap()
        .projection
        .unwrap()
        .presentation_revision;
        for mib in [12, 40] {
            let content = std::fs::read(
                std::path::Path::new(&std::env::var("NIMI_TEST_PRESENTATION_DIR").unwrap())
                    .join(format!("{mib}.vrm")),
            )
            .unwrap();
            let sha = crate::harness_security::sha256_hex(&content);
            let written = commit_presentation(
                channel.clone(),
                LocalAppAgentCommitPresentationRequest {
                    agent_handle: handle.clone(),
                    expected_presentation_revision: revision,
                    intent: json!({"contentFormat":"vrm"}),
                    imported_assets: vec![LocalAppAgentPresentationAssetInput {
                        role: "avatar".into(),
                        file_name: "avatar.vrm".into(),
                        media_type: "model/gltf-binary".into(),
                        sha256: sha.clone(),
                        content: content.clone(),
                    }],
                },
            )
            .await
            .unwrap();
            revision += 1;
            // The formal Electron consumer selected this voice before the
            // Rust carrier replaced the avatar. Neither edit may detach it.
            assert_eq!(
                written["profile"]["defaultVoiceReference"],
                "preset_voice_id:harbor"
            );
            assert_eq!(
                written["profile"]["presetVoiceTarget"],
                json!({
                    "provider": "dashscope", "modelId": "speech-a", "wireDialect": "dashscope.tts"
                })
            );
            let read = presentation_read_asset(
                channel.clone(),
                LocalAppAgentPresentationAssetReadRequest {
                    agent_handle: handle.clone(),
                    asset_ref: written["profile"]["avatarAssetRef"]
                        .as_str()
                        .unwrap()
                        .into(),
                },
            )
            .await
            .unwrap();
            assert_eq!(read["sha256"], sha);
            assert!(
                base64::engine::general_purpose::STANDARD
                    .decode(read["content"].as_str().unwrap())
                    .unwrap()
                    == content
            );
        }
        let configured = commit_presentation(
            channel,
            LocalAppAgentCommitPresentationRequest {
                agent_handle: handle,
                expected_presentation_revision: revision,
                intent: json!({"avatarAutoplay":true}),
                imported_assets: vec![],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            configured["presentationRevision"],
            (revision + 1).to_string()
        );
    }

    fn manager_action_availability() -> Vec<crate::generated::LocalAppAgentManagerActionAvailability>
    {
        [
            LocalAppAgentManagerProductAction::SharedAiConfigRead,
            LocalAppAgentManagerProductAction::SharedAiConfigWrite,
            LocalAppAgentManagerProductAction::AutonomyRead,
            LocalAppAgentManagerProductAction::AutonomyWrite,
            LocalAppAgentManagerProductAction::MemoryInspect,
            LocalAppAgentManagerProductAction::MemoryCorrect,
            LocalAppAgentManagerProductAction::MemoryForget,
            LocalAppAgentManagerProductAction::MemorySwitch,
            LocalAppAgentManagerProductAction::MemoryDelete,
            LocalAppAgentManagerProductAction::AppearanceCommit,
            LocalAppAgentManagerProductAction::AppearanceRestore,
        ]
        .into_iter()
        .map(
            |action| crate::generated::LocalAppAgentManagerActionAvailability {
                action: action as i32,
                state: if action == LocalAppAgentManagerProductAction::AppearanceRestore {
                    LocalAppAgentManagerActionAvailabilityState::Unavailable as i32
                } else {
                    LocalAppAgentManagerActionAvailabilityState::Available as i32
                },
                reason: if action == LocalAppAgentManagerProductAction::AppearanceRestore {
                    LocalAppAgentManagerActionUnavailableReason::PreviousPresentationUnavailable
                        as i32
                } else {
                    LocalAppAgentManagerActionUnavailableReason::None as i32
                },
            },
        )
        .collect()
    }

    #[test]
    fn manager_action_availability_requires_exact_complete_owner_rows() {
        let valid = manager_action_availability();
        let projected = project_manager_action_availability(valid.clone())
            .expect("complete owner availability");
        assert_eq!(projected.as_object().map(JsonMap::len), Some(11));
        assert_eq!(projected["getSharedAIConfig"]["state"], "available");
        assert!(projected["getSharedAIConfig"]["reason"].is_null());
        assert_eq!(
            projected["restorePreviousAppearance"]["reason"],
            "previous-presentation-unavailable"
        );

        let mut duplicate = valid.clone();
        duplicate[10].action = duplicate[0].action;
        let mut unknown = valid.clone();
        unknown[0].action = i32::MAX;
        let mut mismatched = valid.clone();
        mismatched[0].reason = LocalAppAgentManagerActionUnavailableReason::OwnerUnavailable as i32;
        let mut unavailable_without_reason = valid.clone();
        unavailable_without_reason[0].state =
            LocalAppAgentManagerActionAvailabilityState::Unavailable as i32;
        for malformed in [
            valid[..10].to_vec(),
            duplicate,
            unknown,
            mismatched,
            unavailable_without_reason,
        ] {
            assert!(project_manager_action_availability(malformed).is_err());
        }
    }

    #[test]
    fn memory_pagination_is_bounded_and_opaque() {
        for (limit, page_token) in [(1, ""), (100, "opaque-page-2")] {
            assert!(require_memory_page(limit, page_token).is_ok());
        }
        for (limit, page_token) in [(0, ""), (101, ""), (1, " bad "), (1, "bad\npage")] {
            assert!(require_memory_page(limit, page_token).is_err());
        }
        assert!(require_memory_page(1, &"x".repeat(1025)).is_err());
    }

    #[test]
    fn memory_projection_preserves_opaque_next_token_and_rejects_forgotten_content() {
        let projection = project_memory(crate::generated::AgentMemoryProjection {
            outcome: CognitionMemoryOutcome::Ready as i32,
            enabled: true,
            adoption_required: false,
            items: Vec::new(),
            current_count: 2,
            superseded_count: 0,
            forgotten_count: 1,
            next_page_token: "opaque-page-2".to_string(),
        })
        .expect("bounded Memory projection");
        assert_eq!(projection["nextPageToken"], "opaque-page-2");

        let forgotten = crate::generated::AgentMemoryProjection {
            outcome: CognitionMemoryOutcome::Ready as i32,
            enabled: true,
            adoption_required: false,
            items: vec![crate::generated::AgentMemoryItem {
                memory_id: "memory-forgotten".to_string(),
                content: "private original".to_string(),
                epistemic_status: CognitionMemoryEpistemicStatus::Explicit as i32,
                lifecycle: CognitionMemoryLifecycle::Forgotten as i32,
                occurred_at: Some(prost_types::Timestamp {
                    seconds: 1,
                    nanos: 0,
                }),
                updated_at: Some(prost_types::Timestamp {
                    seconds: 1,
                    nanos: 0,
                }),
                source_explanation: "committed fact".to_string(),
                scope_tag: String::new(),
                slot_key: String::new(),
            }],
            current_count: 0,
            superseded_count: 0,
            forgotten_count: 1,
            next_page_token: String::new(),
        };
        assert!(project_memory(forgotten).is_err());
    }

    #[test]
    fn manager_snapshot_projects_only_bounded_camel_case_status() {
        let projected = project_manager_snapshot(crate::generated::LocalAppAgentManagerSnapshot {
            life: Some(crate::generated::LocalAppAgentLifeProjection {
                revision: 1,
                ..Default::default()
            }),
            conversation_context: None,
            lifecycle_status: AgentLifecycleStatus::Active as i32,
            execution_state: AgentExecutionState::ChatActive as i32,
            status_text: "available".to_string(),
            current_emotion: "focused".to_string(),
            source: Some(crate::generated::LocalAppAgentManagerSourceProjection {
                ready: true,
                state: AgentLocalSourceContextState::Ready as i32,
                reason_code: AgentContextProjectionReasonCode::None as i32,
                captured_at: Some(prost_types::Timestamp {
                    seconds: 42,
                    nanos: 7,
                }),
                coverage_sections: vec![crate::generated::LocalAgentSourceCoverageSectionStatus {
                    section: AgentLocalSourceCoverageSection::Identity as i32,
                    state: AgentLocalSourceCoverageState::Complete as i32,
                    required_count: 1,
                    resolved_count: 1,
                    omitted_count: 0,
                }],
                lorebook_ready: true,
                lorebook_item_count: 2,
                lorebook_estimated_tokens: u64::MAX,
            }),
            context: Some(crate::generated::LocalAppAgentManagerContextProjection {
                ready: true,
                state: AgentTurnContextState::Ready as i32,
                reason_code: AgentContextProjectionReasonCode::None as i32,
                lanes: vec![crate::generated::AgentTurnContextLaneSummary {
                    lane_id: AgentTurnContextLaneId::CanonicalMemory as i32,
                    state: AgentTurnContextLaneState::Included as i32,
                    included_item_count: 1,
                    omitted_item_count: 0,
                    truncated_item_count: 0,
                    allocated_tokens: u64::MAX,
                    used_tokens: 8,
                }],
                input_budget_tokens: u64::MAX,
                used_tokens: 8,
                required_input_tokens: 9,
                required_context_window_tokens: 10,
                truncation: vec![crate::generated::AgentTurnContextTruncationSummary {
                    reason: AgentTurnContextTruncationReason::None as i32,
                    omitted_item_count: 0,
                    truncated_item_count: 0,
                }],
                transcript_turn_count: 3,
                memory_item_count: 1,
                media_count: 0,
                tool_count: 0,
                source_adapter_status: AgentSourceCognitionStatus::Ready as i32,
                source_selection_status: AgentSourceCognitionStatus::NoHits as i32,
                conversation_summary_status: AgentConversationSummaryStatus::Absent as i32,
                private_recall_count: 1,
            }),
            action_availability: manager_action_availability(),
        })
        .expect("bounded manager snapshot");

        assert_eq!(projected["lifecycleStatus"], "active");
        assert_eq!(projected["executionState"], "chat-active");
        assert_eq!(projected["source"]["capturedAt"]["seconds"], "42");
        assert_eq!(
            projected["source"]["lorebookEstimatedTokens"],
            u64::MAX.to_string()
        );
        assert_eq!(
            projected["context"]["lanes"][0]["laneId"],
            "canonical_memory"
        );
        assert_eq!(
            projected["context"]["inputBudgetTokens"],
            u64::MAX.to_string()
        );
        assert_eq!(
            projected["actionAvailability"]
                .as_object()
                .map(JsonMap::len),
            Some(11)
        );
        assert_eq!(projected.as_object().map(|record| record.len()), Some(9));
        assert!(projected["conversationContext"].is_null());
        let serialized = projected.to_string();
        for forbidden in [
            "localAgentRef",
            "ownerUserId",
            "prompt",
            "provider",
            "model",
            "storage",
            "generation",
            "score",
        ] {
            assert!(!serialized.contains(forbidden));
        }
    }

    #[test]
    fn fresh_presentation_projection_keeps_previous_profile_and_decimal_revision() {
        let projected = project_presentation(LocalAppAgentPresentationProjection {
            profile: None,
            previous_profile: None,
            default_voice_reference: String::new(),
            presentation_revision: 0,
            avatar_autoplay: false,
            resource_pack_selection: None,
        })
        .expect("fresh presentation projection");
        assert_eq!(projected["presentationRevision"], "0");
        assert!(projected["profile"].is_null());
        assert!(projected["previousProfile"].is_null());
        assert_eq!(projected["avatarAutoplay"], false);
        assert!(projected["resourcePackSelection"].is_null());
        assert_eq!(projected.as_object().map(|record| record.len()), Some(6));
    }

    #[test]
    fn resource_pack_selection_and_asset_keep_the_typed_target_contract() {
        let projected = project_presentation(LocalAppAgentPresentationProjection {
            profile: None,
            previous_profile: None,
            default_voice_reference: String::new(),
            presentation_revision: 3,
            avatar_autoplay: false,
            resource_pack_selection: Some(AgentResourcePackSelection {
                asset_ref: "pack_0123456789ab".to_string(),
                target_id: RESOURCE_PACK_TARGET_ID.to_string(),
                target_version: RESOURCE_PACK_TARGET_VERSION,
            }),
        })
        .expect("Resource Pack selection projection");
        assert_eq!(
            projected["resourcePackSelection"]["assetRef"],
            "pack_0123456789ab"
        );
        assert_eq!(
            projected["resourcePackSelection"]["targetId"],
            RESOURCE_PACK_TARGET_ID
        );

        let asset = project_presentation_asset(
            AgentPresentationAssetMetadata {
                asset_ref: "pack_0123456789ab".to_string(),
                role: AgentPresentationAssetRole::ResourcePack as i32,
                content_format: AgentPresentationFormat::Unspecified as i32,
                file_name: "technical-a.nimipack".to_string(),
                media_type: RESOURCE_PACK_MEDIA_TYPE.to_string(),
                byte_length: 4,
                sha256: "a".repeat(64),
            },
            AgentPresentationAssetRole::ResourcePack,
            &[0x50, 0x4b, 0x03, 0x04],
        )
        .expect("Resource Pack asset projection");
        assert_eq!(asset["role"], "resource-pack");
        assert!(asset.get("contentFormat").is_none());
        assert_eq!(asset["content"], json!("UEsDBA=="));
    }

    #[test]
    fn embedded_glb_animation_is_a_complete_body_and_never_a_vrma() {
        let parsed = parse_presentation_intent(json!({"contentFormat":"glb"}), &[])
            .unwrap()
            .patch
            .unwrap();
        assert_eq!(
            parsed.content_format,
            Some(AgentPresentationFormat::Glb as i32)
        );
        assert_eq!(parsed.motion_asset_ref, None);
        let work = AgentPresentationProfile {
            content_format: AgentPresentationFormat::Glb as i32,
            avatar_asset_ref: "glb_a1".into(),
            work_revision: 15,
            ..Default::default()
        };
        let profile = project_presentation_profile(work).unwrap();
        assert_eq!(profile["contentFormat"], "glb");
        assert_eq!(profile["workRevision"], "15");
        assert_eq!(profile["motionAssetRef"], "");
        let material = AgentPresentationAssetMetadata {
            role: AgentPresentationAssetRole::Avatar as i32,
            content_format: AgentPresentationFormat::Glb as i32,
            file_name: "work.glb".into(),
            media_type: "model/gltf-binary".into(),
            ..Default::default()
        };
        let body = project_presentation_asset(
            material.clone(),
            AgentPresentationAssetRole::Avatar,
            b"data",
        )
        .unwrap();
        assert_eq!(body["role"], "avatar");
        assert_eq!(body["contentFormat"], "glb");
        assert!(
            project_presentation_asset(material, AgentPresentationAssetRole::Motion, b"data")
                .is_err()
        );
    }

    #[test]
    fn work_projection_and_motion_preserve_identity_and_format() {
        let p = project_presentation_profile(AgentPresentationProfile {
            content_format: AgentPresentationFormat::Vrm as i32,
            avatar_asset_ref: "body".into(),
            motion_asset_ref: "listening".into(),
            work_revision: u64::MAX,
            revision: 53,
            ..Default::default()
        })
        .unwrap();
        assert_eq!(p["workRevision"], u64::MAX.to_string());
        assert_eq!(p["revision"], "53");
        assert_eq!(p["motionAssetRef"], "listening");
        let patch = parse_presentation_intent(json!({"motionAssetRef": ""}), &[])
            .unwrap()
            .patch
            .unwrap();
        assert_eq!(patch.motion_asset_ref.as_deref(), Some(""));
        assert!(patch.avatar_asset_ref.is_none());
        assert!(patch.default_voice_reference.is_none());
        assert!(parse_presentation_intent(json!({"contentFormat":"vrma"}), &[]).is_err());

        let mut motion = AgentPresentationAssetMetadata {
            role: AgentPresentationAssetRole::Motion as i32,
            content_format: AgentPresentationFormat::Vrma as i32,
            file_name: "listening.vrma".into(),
            media_type: "model/gltf-binary".into(),
            ..Default::default()
        };
        let role = AgentPresentationAssetRole::Motion;
        let asset = project_presentation_asset(motion.clone(), role, b"xyz").unwrap();
        assert_eq!(asset["role"], "motion");
        assert_eq!(asset["content"], "eHl6");
        assert!(asset.get("contentFormat").is_none());
        motion.content_format = AgentPresentationFormat::Vrm as i32;
        assert!(project_presentation_asset(motion, role, b"xyz").is_err());
    }

    #[test]
    fn presentation_import_accepts_a_complete_work_but_rejects_two_motions() {
        let asset = |role: &str| LocalAppAgentPresentationAssetInput {
            role: role.into(),
            file_name: "file".into(),
            media_type: "model/gltf-binary".into(),
            content: vec![7],
            sha256: "digest".into(),
        };
        let materials =
            parse_presentation_assets(vec![asset("avatar"), asset("background"), asset("motion")])
                .unwrap();
        assert_eq!(
            materials[2].descriptor.role,
            AgentPresentationAssetRole::Motion as i32
        );
        assert!(parse_presentation_assets(vec![asset("motion"), asset("motion")]).is_err());
        assert_eq!(
            asset_limit(AgentPresentationAssetRole::Motion),
            16 * 1024 * 1024
        );
    }

    #[test]
    fn voice_only_profile_projects_nullable_format_and_patch_presence() {
        let projected = project_presentation(LocalAppAgentPresentationProjection {
            profile: Some(AgentPresentationProfile {
                content_format: AgentPresentationFormat::Unspecified as i32,
                avatar_asset_ref: String::new(),
                motion_asset_ref: String::new(),
                work_revision: 0,
                expression_profile_ref: String::new(),
                idle_preset: String::new(),
                interaction_policy_ref: String::new(),
                default_voice_reference: "preset_voice_id:serena".to_string(),
                preset_voice_target: Some(crate::generated::AgentPresetVoiceTarget {
                    provider: "vendor".into(),
                    model_id: "model".into(),
                    wire_dialect: "vendor.tts".into(),
                }),
                avatar_autoplay: true,
                background_asset_ref: String::new(),
                revision: 1,
            }),
            previous_profile: None,
            default_voice_reference: "preset_voice_id:serena".to_string(),
            presentation_revision: 1,
            avatar_autoplay: true,
            resource_pack_selection: None,
        })
        .expect("voice-only presentation projection");
        assert!(projected["profile"]["contentFormat"].is_null());
        assert_eq!(
            projected["profile"]["defaultVoiceReference"],
            "preset_voice_id:serena"
        );
        assert_eq!(projected["avatarAutoplay"], true);
        assert_eq!(
            projected["profile"]["presetVoiceTarget"]["modelId"],
            "model"
        );
        for input in [
            json!({"expectedPresetConfigRevision":"2"}),
            json!({"defaultVoiceReference":"voice_asset_id:asset","expectedPresetConfigRevision":"2"}),
            json!({"defaultVoiceReference":"preset_voice_id:one","expectedPresetConfigRevision":"0"}),
            json!({"defaultVoiceReference":"preset_voice_id:one","expectedPresetConfigRevision":"02"}),
            json!({"defaultVoiceReference":"preset_voice_id:one","presetVoiceTarget":{"modelId":"override"}}),
        ] {
            assert!(parse_presentation_intent(input, &[]).is_err());
        }
        let intent = parse_presentation_intent(
            serde_json::json!({
                "defaultVoiceReference": "preset_voice_id:serena",
                "expectedPresetConfigRevision": "7",
                "avatarAutoplay": false
            }),
            &[],
        )
        .expect("voice-only presentation patch");
        let patch = intent.patch.expect("canonical presentation patch");
        assert!(patch.content_format.is_none());
        assert_eq!(
            patch.default_voice_reference.as_deref(),
            Some("preset_voice_id:serena")
        );
        assert_eq!(patch.expected_preset_config_revision.as_deref(), Some("7"));
        assert_eq!(patch.avatar_autoplay, Some(false));
    }

    #[test]
    fn imported_assets_cross_the_native_boundary_as_owned_bytes() {
        let assets = parse_presentation_assets(vec![LocalAppAgentPresentationAssetInput {
            role: "avatar".to_string(),
            file_name: "avatar.vrm".to_string(),
            media_type: "model/gltf-binary".to_string(),
            content: vec![1, 2, 255],
            sha256: "abc123".to_string(),
        }])
        .expect("imported presentation asset");
        parse_presentation_intent(serde_json::json!({}), &assets)
            .expect("asset-only presentation intent");
        assert!(parse_presentation_intent(serde_json::json!({}), &[]).is_err());
        assert_eq!(assets.len(), 1);
        assert_eq!(
            assets[0].descriptor.role,
            AgentPresentationAssetRole::Avatar as i32
        );
        assert_eq!(assets[0].content, vec![1, 2, 255]);

        let resource_pack = parse_presentation_assets(vec![LocalAppAgentPresentationAssetInput {
            role: "resource-pack".to_string(),
            file_name: "world.nimi.zip".to_string(),
            media_type: "application/vnd.nimi.resource-pack+zip".to_string(),
            content: vec![0x50, 0x4b, 0x03, 0x04],
            sha256: "def456".to_string(),
        }])
        .expect("imported Resource Pack asset");
        assert_eq!(
            resource_pack[0].descriptor.role,
            AgentPresentationAssetRole::ResourcePack as i32
        );
        assert_eq!(resource_pack[0].content, vec![0x50, 0x4b, 0x03, 0x04]);
        let apply = parse_presentation_intent(
            serde_json::json!({ "selectImportedResourcePack": true }),
            &resource_pack,
        )
        .expect("Resource Pack Apply intent");
        assert!(apply.patch.is_none());
        assert!(apply.select_imported_resource_pack);
        let clear = parse_presentation_intent(
            serde_json::json!({ "clearResourcePackSelection": true }),
            &[],
        )
        .expect("Resource Pack Clear intent");
        assert!(clear.patch.is_none());
        assert!(clear.clear_resource_pack_selection);
        assert!(parse_presentation_intent(
            serde_json::json!({ "selectImportedResourcePack": true }),
            &[],
        )
        .is_err());

        assert!(
            parse_presentation_assets(vec![LocalAppAgentPresentationAssetInput {
                role: "avatar".to_string(),
                file_name: "oversized.vrm".to_string(),
                media_type: "model/gltf-binary".to_string(),
                content: vec![0; asset_limit(AgentPresentationAssetRole::Avatar) + 1],
                sha256: "abc123".to_string(),
            }])
            .is_err()
        );
    }
}
