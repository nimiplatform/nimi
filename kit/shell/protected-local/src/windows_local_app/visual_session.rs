use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tonic::transport::Channel;

use crate::generated::{
    append_visual_session_input_request::Input, media_input_ref,
    open_visual_session_request::Source, voice_reference, AppendVisualSessionInputRequest,
    CloseVisualSessionRequest, HostedVisualConversation, InterruptVisualSessionRequest,
    MediaInputItem, MediaInputRef, MediaInputRole, MediaKind, OpenVisualSessionRequest,
    PortraitSessionInput, VideoTransformOperation, VideoTransformScenarioSpec, VisualReferenceKind,
    VisualSceneChange, VoiceReference, VoiceReferenceKind,
};
use crate::grpc_limits::runtime_ai_visual_session_client;
use crate::grpc_status::local_app_error_from_status;
use crate::{
    LocalAppOperationError, LocalAppVisualSessionAppendRequest, LocalAppVisualSessionCloseRequest,
    LocalAppVisualSessionInterruptRequest, LocalAppVisualSessionOpenRequest,
};

use super::{app_ai_config, invalid_payload, untrusted};

fn positive_integer(value: &str) -> Result<u64, LocalAppOperationError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|v| *v > 0)
        .ok_or_else(invalid_payload)
}

pub(super) async fn open(
    channel: Channel,
    input: LocalAppVisualSessionOpenRequest,
) -> Result<Value, LocalAppOperationError> {
    let resolution = input.resolution.unwrap_or_default();
    let source = match input.mode.as_deref().unwrap_or("portrait") {
        "portrait" => Source::Portrait(PortraitSessionInput {
            portrait_artifact_id: input.portrait_artifact_id.ok_or_else(invalid_payload)?,
            resolution,
        }),
        "hosted-conversation" => Source::HostedConversation(HostedVisualConversation {
            portrait_artifact_id: input.portrait_artifact_id.ok_or_else(invalid_payload)?,
            persona: input.persona.ok_or_else(invalid_payload)?,
            resolution,
            voice: input.voice_asset_id.map(|id| VoiceReference {
                kind: VoiceReferenceKind::VoiceAsset as i32,
                reference: Some(voice_reference::Reference::VoiceAssetId(id)),
            }),
        }),
        "camera-transform" => Source::CameraTransform(camera_edit(
            input.transform_kind,
            input.instruction,
            input.image_artifact_ids,
        )?),
        _ => return Err(invalid_payload()),
    };
    let request = OpenVisualSessionRequest {
        selection: app_ai_config::parse_ai_config_selection(input.selection)?,
        route_policy: app_ai_config::parse_route_policy(input.route_policy.as_deref())?,
        source: Some(source),
    };
    let opened = runtime_ai_visual_session_client(channel)
        .open_visual_session(request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let join = opened.presentation.ok_or_else(untrusted)?;
    Ok(json!({
        "visualSessionId": opened.visual_session_id, "generation": opened.generation.to_string(),
        "inputAudio": super::realtime::project_optional_audio_format(opened.input_audio)?,
        "presentation": {
            "channelId": join.channel_id, "applicationId": join.application_id,
            "participantId": join.participant_id, "joinToken": join.join_token,
            "expiresAtUnixSeconds": join.expires_at_unix_seconds.to_string(),
            "renderParticipantId": join.render_participant_id,
            "transport": join.transport,
        }
    }))
}

pub(super) async fn append(
    channel: Channel,
    req: LocalAppVisualSessionAppendRequest,
) -> Result<Value, LocalAppOperationError> {
    let input = match (req.kind.as_str(), req.text, req.pcm_base64) {
        ("reply-text", Some(text), None) => Input::ReplyText(text),
        ("user-text", Some(text), None) => Input::UserText(text),
        ("camera-edit", None, None) => Input::CameraEdit(camera_edit(
            req.transform_kind,
            req.instruction,
            req.image_artifact_ids,
        )?),
        ("scene", None, None) => Input::Scene(VisualSceneChange {
            kind: match req.reference_kind.as_deref() {
                Some("garment") => VisualReferenceKind::Garment,
                Some("object") => VisualReferenceKind::Object,
                Some("background") => VisualReferenceKind::Background,
                _ => return Err(invalid_payload()),
            } as i32,
            image_artifact_id: req.image_artifact_id.ok_or_else(invalid_payload)?,
            instruction: req.instruction.unwrap_or_default(),
        }),
        ("action", Some(text), None) => Input::Action(text),
        ("pcm", None, Some(encoded)) if encoded.len() <= 87384 => {
            Input::PcmAudio(STANDARD.decode(encoded).map_err(|_| invalid_payload())?)
        }
        _ => return Err(invalid_payload()),
    };
    runtime_ai_visual_session_client(channel)
        .append_visual_session_input(AppendVisualSessionInputRequest {
            visual_session_id: req.visual_session_id,
            generation: positive_integer(&req.generation)?,
            sequence: positive_integer(&req.sequence)?,
            input: Some(input),
        })
        .await
        .map_err(local_app_error_from_status)?;
    Ok(json!({}))
}

fn camera_edit(
    operation: Option<String>,
    instruction: Option<String>,
    ids: Option<Vec<String>>,
) -> Result<VideoTransformScenarioSpec, LocalAppOperationError> {
    let operation = match operation.as_deref() {
        Some("virtual_tryon") => VideoTransformOperation::VirtualTryon,
        Some("style_transfer") => VideoTransformOperation::StyleTransfer,
        Some("background_replacement") => VideoTransformOperation::BackgroundReplacement,
        Some("subject_replacement") => VideoTransformOperation::SubjectReplacement,
        _ => return Err(invalid_payload()),
    };
    let inputs = ids
        .unwrap_or_default()
        .into_iter()
        .map(|id| MediaInputItem {
            role: MediaInputRole::Reference as i32,
            media_kind: MediaKind::Image as i32,
            r#ref: Some(MediaInputRef {
                source: Some(media_input_ref::Source::ArtifactId(id)),
                ..Default::default()
            }),
            ..Default::default()
        })
        .collect();
    Ok(VideoTransformScenarioSpec {
        transform_kind: operation as i32,
        instruction: instruction.unwrap_or_default(),
        inputs,
        ..Default::default()
    })
}

pub(super) async fn interrupt(
    channel: Channel,
    req: LocalAppVisualSessionInterruptRequest,
) -> Result<Value, LocalAppOperationError> {
    let reply = runtime_ai_visual_session_client(channel)
        .interrupt_visual_session(InterruptVisualSessionRequest {
            visual_session_id: req.visual_session_id,
            generation: positive_integer(&req.generation)?,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    Ok(json!({"generation": reply.generation.to_string(), "interruptSent": reply.interrupt_sent}))
}

pub(super) async fn close(
    channel: Channel,
    req: LocalAppVisualSessionCloseRequest,
) -> Result<Value, LocalAppOperationError> {
    let reply = runtime_ai_visual_session_client(channel)
        .close_visual_session(CloseVisualSessionRequest {
            visual_session_id: req.visual_session_id,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    Ok(json!({"ended": reply.ended}))
}

pub(super) async fn wait_for_end(channel: Channel, visual_session_id: String) -> Result<Value, LocalAppOperationError> {
    use crate::generated::{ReadVisualSessionEventsRequest, VisualSessionEndReason};
    let mut events = runtime_ai_visual_session_client(channel)
        .read_visual_session_events(ReadVisualSessionEventsRequest { visual_session_id })
        .await.map_err(local_app_error_from_status)?.into_inner();
    let terminal = events.message().await.map_err(local_app_error_from_status)?.ok_or_else(untrusted)?;
    let end_reason = match VisualSessionEndReason::try_from(terminal.end_reason) {
        Ok(VisualSessionEndReason::Closed) => "closed",
        Ok(VisualSessionEndReason::RemoteDisconnected) => "remote-disconnected",
        _ => return Err(untrusted()),
    };
    Ok(json!({ "endReason": end_reason }))
}
