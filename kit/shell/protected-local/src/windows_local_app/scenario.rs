mod music;
mod music_transcription;
mod text_decision;
mod voice_convert;

use serde_json::{json, Map, Value as JsonValue};
use tokio::sync::mpsc;
use tonic::{transport::Channel, Request};

use crate::generated::execute_local_app_scenario_request::Spec as ExecuteSpec;
use crate::generated::execute_local_app_scenario_response::Output as ExecuteOutput;
use crate::generated::get_local_app_scenario_job_response::Result as GetJobResult;
use crate::generated::media_input_ref::Source as MediaInputRefSource;
use crate::generated::stream_local_app_text_turn_event::Payload as TextTurnPayload;
use crate::generated::submit_local_app_scenario_job_request::Spec as JobSpec;
use crate::generated::voice_create_scenario_spec::Source as VoiceCreateSource;
use crate::generated::voice_reference::Reference as VoiceReferenceValue;
use crate::generated::{
    AudioFrameRange, CancelLocalAppScenarioJobRequest as ProtoCancelJobRequest,
    DocumentLayoutScenarioSpec, DocumentOcrScenarioSpec, DocumentRegionRole,
    ExecuteLocalAppScenarioRequest as ProtoExecuteRequest, ExecutionInterruption,
    ExecutionInterruptionCause, ExecutionResubmitDisposition, FaceSwapNoFacePolicy,
    GetLocalAppScenarioJobRequest as ProtoGetJobRequest, GetLocalAppScenarioJobResponse,
    ImageControlType, ImageFaceSwapScenarioSpec, ImageGenerateScenarioSpec,
    ListLocalAppVoiceAssetsRequest as ProtoListVoiceAssetsRequest, LocalAppScenarioArtifact,
    LocalAppScenarioJob, LocalAppScenarioJobEvent, LocalAppTextEmbedOutput,
    LocalAppTextTurnFailed, LocalAppVoiceAsset, LocalAppVoiceCreateJobResult,
    MediaInputAttributes, MediaInputItem, MediaInputRef, MediaInputRole, MediaKind,
    MediaUpscaleScenarioSpec, MusicScoreFormat,
    ReadLocalAppArtifactRequest as ProtoReadArtifactRequest, ScenarioJobEventType,
    ScenarioJobStatus, ScenarioJobStopOutcome, ScenarioJobSubmissionOutcome, ScenarioType,
    SoundEffectGenerateScenarioSpec, SpeechSynthesizeScenarioSpec, SpeechTimingMode,
    SpeechTranscribeScenarioSpec, SubmitLocalAppScenarioJobRequest as ProtoSubmitJobRequest,
    SubscribeLocalAppScenarioJobEventsRequest, TextEmbedScenarioSpec,
    UploadLocalAppArtifactRequest as ProtoUploadArtifactRequest, VideoFaceSwapScenarioSpec,
    VideoGenerateScenarioSpec, VideoGenerationOptions, VideoMode, VisionLocateBox,
    VisionLocateGeometry, VisionLocateResult, VisionLocateScenarioSpec, VoiceAssetStatus,
    VoiceCreateScenarioSpec, VoiceCreationSource, VoiceReference, VoiceReferenceKind,
    VoiceRenderHints, VoiceT2vInput, VoiceV2vInput, WorldGenerateScenarioSpec,
    WorldImageProjection,
};
use crate::grpc_status::{local_app_error_from_status, local_app_execute_error_from_status};
use crate::{
    LocalAppOperationError, LocalAppReasonCode, LocalAppScenarioCancelRequest, LocalAppScenarioExecuteRequest,
    LocalAppScenarioGetRequest, LocalAppScenarioJobSubscribeRequest,
    LocalAppScenarioListVoiceAssetsRequest, LocalAppScenarioReadArtifactRequest,
    LocalAppScenarioStreamReceiver, LocalAppScenarioSubmitRequest,
    LocalAppScenarioUploadArtifactRequest, LocalAppArtifactUploadSource, LocalAppTextTurnRequest,
};

#[cfg(test)]
use super::base64_bytes_input;
use super::{app_ai_config, base64_bytes_output, invalid_payload, text_behavior, untrusted};

const UNARY_TIMEOUT_SECONDS: u64 = 120;
const MAX_ARTIFACT_BYTES: usize = crate::RUNTIME_MAX_INLINE_PAYLOAD_BYTES;
const MAX_ARTIFACTS: usize = 16;
const MAX_IDENTIFIER_BYTES: usize = 128;
const MAX_TRACE_BYTES: usize = 512;
const MAX_REASON_DETAIL_BYTES: usize = 1024;
const MAX_ACTION_HINT_BYTES: usize = 512;
const MAX_PROMPT_BYTES: usize = 32 * 1024;
const MAX_URI_BYTES: usize = 2048;
const MAX_MEDIA_INPUTS: usize = 64;
const MAX_DISPLAY_NAME_BYTES: usize = 256;
const MAX_TRANSCRIPTION_TEXT_BYTES: usize = 1024 * 1024;

// @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
pub(super) async fn execute(
    channel: Channel,
    request: LocalAppScenarioExecuteRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    let spec = parse_execute_spec(request.spec)?;
    let deadline = execute_deadline(request.timeout, &spec)?;
    let selection = app_ai_config::parse_ai_config_selection(request.selection)?;
    let route_policy = app_ai_config::parse_route_policy(request.route_policy.as_deref())?;
    let decide = match &spec {
        ExecuteSpec::TextDecide(value) => Some(value.clone()),
        _ => None,
    };
    // Runtime owns the caller deadline, carried with the call rather than as a
    // transport deadline, so a cancel before it stays distinct from its expiry.
    // The local timer only bounds the call a little beyond it, for a service
    // that never answers. Either expiry leaves the session valid.
    let grpc_request = Request::new(ProtoExecuteRequest {
        spec: Some(spec),
        timeout_ms: execute_deadline_millis(deadline),
        selection,
        route_policy,
    });
    let mut client = crate::grpc_limits::runtime_ai_client(channel);
    let started = std::time::Instant::now();
    let local_bound = deadline + LOCAL_DEADLINE_GRACE;
    let response = match tokio::time::timeout(local_bound, client.execute_local_app_scenario(grpc_request)).await {
        Ok(result) => result
            .map_err(|status| {
                local_app_execute_error_from_status(status, execute_deadline_elapsed(started.elapsed(), deadline))
            })?
            .into_inner(),
        Err(_) => return Err(LocalAppOperationError::new(LocalAppReasonCode::Timeout, true)),
    };
    valid_runtime_text(&response.trace_id, MAX_TRACE_BYTES)?;
    match (decide.is_some(), matches!(response.output, Some(ExecuteOutput::TextDecide(_)))) {
        // A decide call answered with another output keeps the protected session.
        (true, false) => return Err(text_decision::output_invalid()),
        (false, true) => return Err(untrusted()),
        _ => {}
    }
    let output = match response.output.ok_or_else(untrusted)? {
        ExecuteOutput::TextRerank(value) => {
            let results: Vec<_> = value.results.into_iter().map(|row| json!({
                "index": row.index, "relevanceScore": row.relevance_score
            })).collect();
            json!({"type": "text-rerank", "results": results})
        }
        ExecuteOutput::TextEmbed(value) => project_embedding_output(value)?,
        ExecuteOutput::TextGenerate(value) => text_behavior::project_output(value)?,
        ExecuteOutput::TextDecide(value) => {
            text_decision::project(decide.as_ref().ok_or_else(untrusted)?, value)?
        }
    };
    Ok(json!({"output": output, "traceId": response.trace_id}))
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
fn project_embedding_output(value: LocalAppTextEmbedOutput) -> Result<JsonValue, LocalAppOperationError> {
    valid_runtime_text(&value.space_id, MAX_IDENTIFIER_BYTES)?;
    if value.vectors.is_empty() || value.vectors.len() > 16 {
        return Err(untrusted());
    }
    let vectors = value.vectors.into_iter().map(|vector| {
        if vector.values.is_empty() || vector.values.len() > 8192 || vector.values.iter().any(|entry| !entry.is_finite()) {
            return Err(untrusted());
        }
        Ok(JsonValue::Array(vector.values.into_iter().map(JsonValue::from).collect()))
    }).collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let mut output = json!({"type": "text-embed", "vectors": vectors, "spaceId": value.space_id});
    if let Some(usage) = value.usage {
        output["usage"] = text_behavior::project_token_usage(usage)?;
    }
    Ok(output)
}

/// Runtime's clock advances in coarse ticks (up to 15.6 ms on Windows), so its
/// deadline reply can arrive up to about one tick before this call's own
/// deadline as measured here.
const RUNTIME_DEADLINE_CLOCK_SLACK: std::time::Duration = std::time::Duration::from_millis(32);

/// How long past the caller deadline this side waits for Runtime's own
/// deadline reply before it gives up on an unresponsive service.
const LOCAL_DEADLINE_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// The deadline as the request's millisecond field; it is at most the carrier
/// bound, so it always fits.
fn execute_deadline_millis(deadline: std::time::Duration) -> i32 {
    i32::try_from(deadline.as_millis()).unwrap_or(i32::MAX)
}

/// Whether a Runtime failure arrived at this call's own deadline. A caller
/// cancel never reaches here: it drops the call instead.
fn execute_deadline_elapsed(elapsed: std::time::Duration, deadline: std::time::Duration) -> bool {
    elapsed + RUNTIME_DEADLINE_CLOCK_SLACK >= deadline
}

fn execute_deadline(
    timeout: Option<std::time::Duration>,
    spec: &ExecuteSpec,
) -> Result<std::time::Duration, LocalAppOperationError> {
    let Some(timeout) = timeout else {
        return Ok(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    };
    let ms = i32::try_from(timeout.as_millis()).map_err(|_| invalid_payload())?;
    let functions = matches!(spec, ExecuteSpec::TextGenerate(text) if !text.tools.is_empty());
    text_behavior::checked_timeout_ms(ms, functions)?;
    if std::time::Duration::from_millis(ms as u64) != timeout {
        return Err(invalid_payload());
    }
    Ok(timeout)
}

pub(super) async fn submit_job(
    channel: Channel,
    request: LocalAppScenarioSubmitRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    let spec = parse_job_spec(request.spec)?;
    if !request.client_submission_id.is_empty() {
        require_submission_id(&request.client_submission_id)?;
    }
    let selection = app_ai_config::parse_ai_config_selection(request.selection)?;
    let route_policy = app_ai_config::parse_route_policy(request.route_policy.as_deref())?;
    if request.timeout_ms != 0 {
        return Err(LocalAppOperationError::new(
            LocalAppReasonCode::AiMediaOptionUnsupported,
            false,
        ));
    }
    let mut grpc_request = Request::new(ProtoSubmitJobRequest {
        spec: Some(spec),
        client_submission_id: request.client_submission_id,
        selection,
        route_policy,
    });
    grpc_request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .submit_local_app_scenario_job(grpc_request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    Ok(json!({"job": project_job(response.job.ok_or_else(untrusted)?)?}))
}

pub(super) async fn get_job(
    channel: Channel,
    request: LocalAppScenarioGetRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    if request.client_submission_id.is_empty() {
        require_identifier(&request.job_id)?;
    } else {
        require_submission_id(&request.client_submission_id)?;
        if !request.job_id.is_empty() { return Err(invalid_payload()); }
    }
    let mut grpc_request = Request::new(ProtoGetJobRequest {
        job_id: request.job_id,
        client_submission_id: request.client_submission_id,
    });
    grpc_request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .get_local_app_scenario_job(grpc_request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_get_job_response(response)
}

fn project_get_job_response(
    response: GetLocalAppScenarioJobResponse,
) -> Result<JsonValue, LocalAppOperationError> {
    let job = response.job.ok_or_else(untrusted)?;
    let completed = job.status == ScenarioJobStatus::Completed as i32;
    let scenario = job.scenario_type;
    let mut result = json!({
        "job": project_job(job.clone())?,
    });
    match response.result {
        Some(GetJobResult::VoiceCreate(LocalAppVoiceCreateJobResult {
            asset,
            voice_reference,
        })) => {
            if !completed || scenario != ScenarioType::VoiceCreate as i32 {
                return Err(untrusted());
            }
            validate_voice_job_result(&job, asset.as_ref(), voice_reference.as_ref())?;
            result["voiceCreate"] = json!({
                "asset": project_voice_asset(asset.ok_or_else(untrusted)?)?,
                "voiceReference": project_voice_asset_reference(voice_reference.ok_or_else(untrusted)?)?,
            });
        }
        Some(GetJobResult::DocumentLayout(page)) => {
            if !completed
                || scenario != ScenarioType::DocumentLayout as i32
                || !job.artifacts.is_empty()
            {
                return Err(untrusted());
            }
            require_runtime_identifier(&page.image_artifact_id)?;
            if page.width == 0
                || page.height == 0
                || page.regions.len() > 8192
                || prost::Message::encoded_len(&page) > 1024 * 1024
            {
                return Err(untrusted());
            }
            let mut regions = Vec::with_capacity(page.regions.len());
            for region in page.regions {
                let role = DocumentRegionRole::try_from(region.role).map_err(|_| untrusted())?;
                let score = region.confidence.ok_or_else(untrusted)?;
                if role == DocumentRegionRole::Unspecified || !(0.0..=1.0).contains(&score) {
                    return Err(untrusted());
                }
                regions.push(json!({"role": role.as_str_name(), "box": document_box(region.r#box)?, "confidence": score}));
            }
            result["documentLayout"] = json!({"imageArtifactId": page.image_artifact_id, "width": page.width, "height": page.height, "regions": regions});
        }
        Some(GetJobResult::DocumentOcr(page)) => {
            if !completed
                || scenario != ScenarioType::DocumentOcr as i32
                || !job.artifacts.is_empty()
            {
                return Err(untrusted());
            }
            require_runtime_identifier(&page.image_artifact_id)?;
            if page.width == 0
                || page.height == 0
                || page.words.len() > 32768
                || prost::Message::encoded_len(&page) > 1024 * 1024
            {
                return Err(untrusted());
            }
            let mut words = Vec::with_capacity(page.words.len());
            for word in page.words {
                if word.text.trim().is_empty() || word.text.len() > 8192 {
                    return Err(untrusted());
                }
                let mut value = json!({"text": word.text, "box": document_box(word.r#box)?, "blockIndex": word.block_index, "lineIndex": word.line_index});
                if let Some(quad) = word.quad {
                    value["quad"] = document_word_quad(quad)?;
                }
                if let Some(score) = word.confidence {
                    if !(0.0..=1.0).contains(&score) {
                        return Err(untrusted());
                    }
                    value["confidence"] = json!(score);
                }
                words.push(value);
            }
            result["documentOcr"] = json!({"imageArtifactId": page.image_artifact_id, "width": page.width, "height": page.height, "words": words});
        }
        Some(GetJobResult::VisionLocate(vision)) => {
            if !completed
                || scenario != ScenarioType::VisionLocate as i32
                || !job.artifacts.is_empty()
            {
                return Err(untrusted());
            }
            result["visionLocate"] = project_vision_locate(vision)?;
        }
        None => {
            if completed
                && (scenario == ScenarioType::VoiceCreate as i32
                    || scenario == ScenarioType::VisionLocate as i32
                    || scenario == ScenarioType::DocumentLayout as i32
                    || scenario == ScenarioType::DocumentOcr as i32)
            {
                return Err(untrusted());
            }
        }
    }
    if let Some(issue) = response.observation_issue {
        let reason =
            crate::generated::ReasonCode::try_from(issue.reason_code).map_err(|_| untrusted())?;
        if reason == crate::generated::ReasonCode::Unspecified || issue.observed_at.is_none() {
            return Err(untrusted());
        }
        result["observationIssue"] = json!({
            "reasonCode": enum_token(reason.as_str_name(), "REASON_CODE_"),
            "observedAt": project_timestamp(issue.observed_at)?
        });
    }
    Ok(result)
}

pub(super) async fn cancel_job(
    channel: Channel,
    request: LocalAppScenarioCancelRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_identifier(&request.job_id)?;
    require_optional_trimmed_text(&request.reason, MAX_ACTION_HINT_BYTES)?;
    let mut grpc_request = Request::new(ProtoCancelJobRequest {
        job_id: request.job_id,
        reason: request.reason,
    });
    grpc_request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .cancel_local_app_scenario_job(grpc_request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    Ok(json!({"job": project_job(response.job.ok_or_else(untrusted)?)?}))
}

pub(super) async fn subscribe_job(
    channel: Channel,
    request: LocalAppScenarioJobSubscribeRequest,
) -> Result<LocalAppScenarioStreamReceiver, LocalAppOperationError> {
    require_identifier(&request.job_id)?;
    let mut stream = crate::grpc_limits::runtime_ai_client(channel)
        .subscribe_local_app_scenario_job_events(SubscribeLocalAppScenarioJobEventsRequest {
            job_id: request.job_id,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let (sender, receiver) = mpsc::channel(32);
    tokio::spawn(async move {
        let mut last_sequence = 0u64;
        loop {
            match stream.message().await {
                Ok(Some(event)) => {
                    let projected = if event.sequence <= last_sequence {
                        Err(untrusted())
                    } else {
                        last_sequence = event.sequence;
                        project_job_event(event)
                    };
                    if sender.send(projected).await.is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(status) => {
                    let _ = sender.send(Err(local_app_error_from_status(status))).await;
                    break;
                }
            }
        }
    });
    Ok(receiver)
}

pub(super) async fn stream_text_turn(
    channel: Channel,
    request: LocalAppTextTurnRequest,
) -> Result<LocalAppScenarioStreamReceiver, LocalAppOperationError> {
    let request = text_behavior::request(request)?;
    let deadline = (request.timeout_ms > 0)
        .then(|| std::time::Duration::from_millis(request.timeout_ms as u64));
    let started = std::time::Instant::now();
    let bound = deadline.map(|d| tokio::time::Instant::from_std(started + d + LOCAL_DEADLINE_GRACE));
    let (sender, receiver) = mpsc::channel(32);
    tokio::spawn(async move {
        let convert = |status| match deadline {
            Some(d) => local_app_execute_error_from_status(status, execute_deadline_elapsed(started.elapsed(), d)),
            None => local_app_error_from_status(status),
        };
        let forward = async {
            let mut client = crate::grpc_limits::runtime_ai_client(channel);
            let mut stream = client.stream_local_app_text_turn(request).await.map_err(convert)?.into_inner();
            let mut expected_sequence = 1u64;
            let mut total_delta_bytes = 0usize;
            while let Some(event) = stream.message().await.map_err(convert)? {
                let value = project_text_turn_event(event, expected_sequence, &mut total_delta_bytes)?;
                if matches!(value.get("type").and_then(JsonValue::as_str), Some("completed" | "failed")) {
                    return Ok(Some(value));
                }
                if sender.send(Ok(value)).await.is_err() {
                    return Ok(None);
                }
                expected_sequence += 1;
            }
            Ok(None)
        };
        finish_text_turn(&sender, bound, forward).await;
    });
    Ok(receiver)
}

// A single watchdog spans admission, all deltas and backpressure. Dropping
// the receiver cancels the RPC. Once a terminal reply has been read, waiting
// for the consumer must not turn that reply into a timeout.
async fn finish_text_turn(
    sender: &mpsc::Sender<Result<JsonValue, LocalAppOperationError>>,
    bound: Option<tokio::time::Instant>,
    forward: impl std::future::Future<Output = Result<Option<JsonValue>, LocalAppOperationError>>,
) {
    let wait = async {
        match bound {
            Some(at) => tokio::time::sleep_until(at).await,
            None => std::future::pending().await,
        }
    };
    let terminal = tokio::select! {
        biased;
        _ = sender.closed() => return,
        result = forward => result,
        _ = wait => Err(LocalAppOperationError::new(LocalAppReasonCode::Timeout, true)),
    };
    if let Some(event) = terminal.transpose() {
        let _ = sender.send(event).await;
    }
}

pub(super) async fn read_artifact(
    channel: Channel,
    request: LocalAppScenarioReadArtifactRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    require_identifier(&request.artifact_id)?;
    let mut grpc_request = Request::new(ProtoReadArtifactRequest {
        artifact_id: request.artifact_id,
    });
    grpc_request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .read_local_app_artifact(grpc_request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    if response.bytes.len() > MAX_ARTIFACT_BYTES
        || response.size_bytes < 0
        || response.size_bytes as usize != response.bytes.len()
        || !valid_mime(&response.mime_type)
    {
        return Err(untrusted());
    }
    Ok(
        json!({"bytes": base64_bytes_output(&response.bytes), "mimeType": response.mime_type, "sizeBytes": response.size_bytes}),
    )
}

pub(super) async fn upload_artifact(
    channel: Channel,
    request: LocalAppScenarioUploadArtifactRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    if request.bytes.is_empty() == request.source.is_none()
        || request.bytes.len() > MAX_ARTIFACT_BYTES
        || !valid_upload_mime(&request.mime_type)
    {
        return Err(invalid_payload());
    }
    if request.mime_type == "text/vnd.abc" && (request.bytes.is_empty() || request.bytes.len() > 1048576 || request.source.is_some() || request.audio_preparation.is_some()) { return Err(invalid_payload()); }
    let expected_size = request.bytes.len();
    let expected_mime = request.mime_type.clone();
    let canonical = request.audio_preparation.is_some();
    let from_asset = matches!(&request.source, Some(LocalAppArtifactUploadSource::AppAsset { .. }));
    let asset_limit = match expected_mime.split_once('/').map(|pair| pair.0) {
        Some("audio") => 64 << 20,
        Some("video") => 256 << 20,
        _ => 32 << 20,
    };
    if !from_asset && !canonical && expected_mime != "text/vnd.abc" {
        return Err(invalid_payload());
    }
    let mut target_rate = 0;
    let preparation = match request.audio_preparation {
        Some(value) => {
            if request.source.is_none() || value.profile != "canonical-pcm-v1"
                || !matches!(expected_mime.as_str(), "audio/wav" | "audio/mpeg" | "audio/flac")
                || value.target_sample_rate_hz.is_some_and(|rate| !(8000..=96000).contains(&rate) || expected_mime != "audio/wav")
            {
                return Err(invalid_payload());
            }
            let channel_mode = match value.channel_mode.as_deref() {
                None | Some("") => crate::generated::CanonicalChannelMode::Unspecified,
                Some("PRESERVE") => crate::generated::CanonicalChannelMode::Preserve,
                Some("MONO_TO_STEREO") => crate::generated::CanonicalChannelMode::MonoToStereo,
                Some("STEREO_TO_MONO") => crate::generated::CanonicalChannelMode::StereoToMono,
                Some(_) => return Err(invalid_payload()),
            };
            target_rate = value.target_sample_rate_hz.unwrap_or(0);
            Some(crate::generated::LocalAppCanonicalAudioPreparation {
                target_sample_rate_hz: target_rate,
                channel_mode: channel_mode as i32,
            })
        }
        None => None,
    };
    let (app_asset_relative_path, source_artifact_id) = match request.source {
        Some(LocalAppArtifactUploadSource::AppAsset { relative_path }) => {
            if relative_path.is_empty() || relative_path.len() > 4096 || relative_path.contains('\0') {
                return Err(invalid_payload());
            }
            (relative_path, String::new())
        }
        Some(LocalAppArtifactUploadSource::Artifact { artifact_id }) => {
            require_identifier(&artifact_id).map_err(|_| invalid_payload())?;
            if expected_mime != "audio/wav" {
                return Err(invalid_payload());
            }
            (String::new(), artifact_id)
        }
        None => (String::new(), String::new()),
    };
    let mut grpc_request = Request::new(ProtoUploadArtifactRequest {
        bytes: request.bytes,
        mime_type: request.mime_type,
        app_asset_relative_path,
        source_artifact_id,
        audio_preparation: preparation,
    });
    grpc_request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .upload_local_app_artifact(grpc_request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    require_identifier(&response.artifact_id).map_err(|_| untrusted())?;
    let mut projected = json!({
        "artifactId": response.artifact_id,
        "sizeBytes": response.size_bytes,
        "mimeType": response.mime_type,
    });
    if canonical {
        if response.expires_at.is_none() { return Err(untrusted()); }
        projected["expiresAt"] = project_timestamp(response.expires_at)?;
        let info = response.audio_info.ok_or_else(untrusted)?;
        if response.mime_type != "audio/wav"
            || !(1..=512 * 1024 * 1024).contains(&response.size_bytes)
            || !(8000..=96000).contains(&info.sample_rate_hz)
            || !(1..=2).contains(&info.channels)
            || info.frame_count == 0
            || info.frame_count > u64::from(info.sample_rate_hz) * 600
            || info.duration_ms != (info.frame_count * 1000 / u64::from(info.sample_rate_hz)) as i64
            || response.size_bytes < (info.frame_count * u64::from(info.channels) * 4 + 44) as i64
            || (target_rate != 0 && target_rate != info.sample_rate_hz)
        {
            return Err(untrusted());
        }
        projected["audioInfo"] = json!({"sampleRateHz": info.sample_rate_hz, "channels": info.channels,
            "frameCount": info.frame_count, "durationMs": info.duration_ms});
    } else if expected_mime == "text/vnd.abc" {
        if response.size_bytes != expected_size as i64 || response.mime_type != expected_mime || response.audio_info.is_some() || response.expires_at.is_none() { return Err(untrusted()); }
        projected["expiresAt"] = project_timestamp(response.expires_at)?;
    } else if !(1..=asset_limit).contains(&response.size_bytes)
        || response.mime_type != expected_mime || response.audio_info.is_some() || response.expires_at.is_some()
    {
        return Err(untrusted());
    }
    Ok(projected)
}

fn require_submission_id(value: &str) -> Result<(), LocalAppOperationError> {
    if value.is_empty() || value.len() > 128 || !value.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') {
        return Err(invalid_payload());
    }
    Ok(())
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r109
pub(super) async fn delete_voice_asset(
    channel: Channel,
    voice_asset_id: String,
) -> Result<JsonValue, LocalAppOperationError> {
    require_identifier(&voice_asset_id)?;
    let mut request = Request::new(crate::generated::DeleteLocalAppVoiceAssetRequest { voice_asset_id });
    request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .delete_local_app_voice_asset(request).await
        .map_err(local_app_error_from_status)?.into_inner();
    if !response.deleted { return Err(untrusted()); }
    Ok(json!({ "deleted": true }))
}

pub(super) async fn list_voice_assets(
    channel: Channel,
    request: LocalAppScenarioListVoiceAssetsRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    if !(0..=200).contains(&request.page_size) || !valid_page_token(&request.page_token) {
        return Err(invalid_payload());
    }
    let mut grpc_request = Request::new(ProtoListVoiceAssetsRequest {
        page_size: request.page_size,
        page_token: request.page_token,
    });
    grpc_request.set_timeout(std::time::Duration::from_secs(UNARY_TIMEOUT_SECONDS));
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .list_local_app_voice_assets(grpc_request)
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    if response.assets.len() > 200 || !valid_page_token(&response.next_page_token) {
        return Err(untrusted());
    }
    Ok(json!({
        "assets": response.assets.into_iter().map(project_voice_asset).collect::<Result<Vec<_>, _>>()?,
        "nextPageToken": response.next_page_token,
    }))
}

fn retrieval_image_ids(value: &JsonValue, limit: usize) -> Result<Vec<String>, LocalAppOperationError> {
    let ids = string_array(value, limit, MAX_IDENTIFIER_BYTES, false)?;
    if ids.is_empty() { return Err(invalid_payload()); }
    for id in &ids { require_identifier(id)?; }
    Ok(ids)
}

fn parse_execute_spec(value: JsonValue) -> Result<ExecuteSpec, LocalAppOperationError> {
    let mut object = exact_object(value)?;
    let kind = string_field(&object, "type")?.to_string();
    match kind.as_str() {
        "text-generate" => {
            object.remove("type");
            if object.contains_key("selection") || object.contains_key("routePolicy") || object.contains_key("timeoutMs") {
                return Err(invalid_payload());
            }
            let input: LocalAppTextTurnRequest =
                serde_json::from_value(JsonValue::Object(object)).map_err(|_| invalid_payload())?;
            Ok(ExecuteSpec::TextGenerate(text_behavior::spec(input)?))
        }
        "text-rerank" => {
            let images = object.contains_key("imageArtifactIds");
            let field_name = if images { "imageArtifactIds" } else { "documents" };
            allowed_keys(&object, &["type", "query", field_name], &["type", "query", field_name])?;
            let query = string_field(&object, "query")?.to_owned();
            if query.trim().is_empty() { return Err(invalid_payload()); }
            let (documents, image_artifact_ids) = if images {
                (Vec::new(), retrieval_image_ids(field(&object, field_name)?, 40)?)
            } else {
                let values = field(&object, "documents")?.as_array().ok_or_else(invalid_payload)?;
                if !(1..=1000).contains(&values.len()) { return Err(invalid_payload()); }
                let documents = values.iter().map(|value| value.as_str().filter(|text| !text.trim().is_empty())
                    .map(str::to_owned).ok_or_else(invalid_payload)).collect::<Result<Vec<_>, _>>()?;
                (documents, Vec::new())
            };
            Ok(ExecuteSpec::TextRerank(crate::generated::TextRerankScenarioSpec { query, documents, image_artifact_ids }))
        }
        "text-embed" => {
            let images = object.contains_key("imageArtifactIds");
            let field_name = if images { "imageArtifactIds" } else { "inputs" };
            allowed_keys(&object, &["type", field_name, "dimensions", "purpose"], &["type", field_name])?;
            let (inputs, image_artifact_ids) = if images {
                (Vec::new(), retrieval_image_ids(field(&object, field_name)?, 16)?)
            } else {
                let inputs = string_array(field(&object, "inputs")?, 16, MAX_PROMPT_BYTES, false)?;
                if inputs.is_empty() || inputs.iter().map(String::len).sum::<usize>() > 64 * 1024 { return Err(invalid_payload()); }
                (inputs, Vec::new())
            };
            Ok(ExecuteSpec::TextEmbed(TextEmbedScenarioSpec {
                inputs, image_artifact_ids,
                purpose: match object.get("purpose").and_then(JsonValue::as_str) {
                    None if !object.contains_key("purpose") => crate::generated::TextEmbedPurpose::Unspecified as i32,
                    Some("retrieval-document") => crate::generated::TextEmbedPurpose::RetrievalDocument as i32,
                    Some("retrieval-query") => crate::generated::TextEmbedPurpose::RetrievalQuery as i32,
                    _ => return Err(invalid_payload()),
                },
                dimensions: optional_integer_field(&object, "dimensions")?
                    .map(|value| u32::try_from(value).ok().filter(|value| *value > 0).ok_or_else(invalid_payload))
                    .transpose()?,
            }))
        }
        "text-decide" => Ok(ExecuteSpec::TextDecide(text_decision::parse(&object)?)),
        _ => Err(invalid_payload()),
    }
}

fn parse_job_spec(value: JsonValue) -> Result<JobSpec, LocalAppOperationError> {
    let object = exact_object(value)?;
    match string_field(&object, "type")? {
        "video-portrait-animate" => {
            allowed_keys(&object, &["type","inputs","text","timeline","resolution"], &["type","inputs"])?;
            let inputs = parse_media_input_items(field(&object,"inputs")?, &[MediaInputRole::Source,MediaInputRole::Performance,MediaInputRole::Reference], &[MediaKind::Image,MediaKind::Audio], DEFAULT_MAX_AUDIO_END_FRAME)?;
            let mut timeline = Vec::new();
            if let Some(raw) = object.get("timeline") {
                for entry in raw.as_array().ok_or_else(invalid_payload)? {
                    let cue = entry.as_object().ok_or_else(invalid_payload)?;
                    exact_keys(cue, &["startMs","endMs","instruction"])?;
                    let start_ms = field(cue,"startMs")?.as_u64().and_then(|n|u32::try_from(n).ok()).ok_or_else(invalid_payload)?;
                    let end_ms = field(cue,"endMs")?.as_u64().and_then(|n|u32::try_from(n).ok()).ok_or_else(invalid_payload)?;
                    timeline.push(crate::generated::PortraitActionCue {start_ms,end_ms,instruction:required_text_field(cue,"instruction",8192)?});
                }
            }
            Ok(JobSpec::VideoPortraitAnimate(crate::generated::VideoPortraitAnimateScenarioSpec {
                inputs, timeline, text:optional_present_text_field(&object,"text",32768)?, resolution:optional_present_text_field(&object,"resolution",16)?,
            }))
        }
        "video-transform" => {
            allowed_keys(&object,&["type","inputs","transformKind","instruction","text","voiceRef"],&["type","inputs","transformKind"])?;
            let op = match string_field(&object,"transformKind")? {
                "style_transfer"=>crate::generated::VideoTransformOperation::StyleTransfer,
                "virtual_tryon"=>crate::generated::VideoTransformOperation::VirtualTryon,
                "subject_replacement"=>crate::generated::VideoTransformOperation::SubjectReplacement,
                "background_replacement"=>crate::generated::VideoTransformOperation::BackgroundReplacement,
                "lip_sync"=>crate::generated::VideoTransformOperation::LipSync,
                _=>return Err(invalid_payload()),
            };
            let inputs = parse_media_input_items(field(&object,"inputs")?, &[MediaInputRole::Source,MediaInputRole::Performance,MediaInputRole::Reference,MediaInputRole::Identity], &[MediaKind::Image,MediaKind::Audio,MediaKind::Video], DEFAULT_MAX_AUDIO_END_FRAME)?;
            let voice_ref = object.get("voiceRef").map(parse_voice_ref).transpose()?.flatten();
            Ok(JobSpec::VideoTransform(crate::generated::VideoTransformScenarioSpec {
                inputs, transform_kind:op as i32, voice_ref, instruction:optional_present_text_field(&object,"instruction",32768)?, text:optional_present_text_field(&object,"text",32768)?,
            }))
        }
        "text-annotate" => {
            exact_keys(&object, &["type", "language", "texts"])?;
            let language = string_field(&object, "language")?;
            if !(2..=16).contains(&language.len()) || !language.bytes().all(|c| c.is_ascii_lowercase() || c == b'-') {
                return Err(invalid_payload());
            }
            let values = field(&object, "texts")?.as_array().ok_or_else(invalid_payload)?;
            if values.is_empty() || values.len() > 64 { return Err(invalid_payload()); }
            let texts: Vec<String> = values.iter().map(|v| v.as_str().map(String::from).ok_or_else(invalid_payload)).collect::<Result<_, _>>()?;
            if texts.iter().map(String::len).sum::<usize>() > 524288 { return Err(invalid_payload()); }
            Ok(JobSpec::TextAnnotate(crate::generated::TextAnnotateScenarioSpec { language: language.into(), texts }))
        }
        "video-face-swap" => {
            exact_keys(&object, &["type", "referenceImageArtifactId", "targetVideoArtifactId", "noFacePolicy"])?;
            let reference_image_artifact_id = required_text_field(&object, "referenceImageArtifactId", MAX_IDENTIFIER_BYTES)?;
            let target_video_artifact_id = required_text_field(&object, "targetVideoArtifactId", MAX_IDENTIFIER_BYTES)?;
            require_identifier(&reference_image_artifact_id)?;
            require_identifier(&target_video_artifact_id)?;
            let no_face_policy = match string_field(&object, "noFacePolicy")? {
                "fail" => FaceSwapNoFacePolicy::Fail,
                "preserve-frame" => FaceSwapNoFacePolicy::PreserveFrame,
                _ => return Err(invalid_payload()),
            };
            Ok(JobSpec::VideoFaceSwap(VideoFaceSwapScenarioSpec { reference_image_artifact_id, target_video_artifact_id, no_face_policy: no_face_policy as i32 }))
        }
        "vision-head-reconstruct" | "vision-face-track" => {
            exact_keys(&object, &["type", "inputs"])?;
            let items = field(&object, "inputs")?.as_array().ok_or_else(invalid_payload)?;
            let [source] = items.as_slice() else { return Err(invalid_payload()); };
            if source.get("attributes").is_some() {
                return Err(invalid_payload());
            }
            let tracking = string_field(&object, "type")? == "vision-face-track";
            let kind = if tracking { MediaKind::Video } else { MediaKind::Image };
            let item = parse_media_input_item(
                source,
                &[MediaInputRole::Source],
                &[kind],
                DEFAULT_MAX_AUDIO_END_FRAME,
            )?;
            if !matches!(item.r#ref.as_ref().and_then(|r| r.source.as_ref()), Some(MediaInputRefSource::ArtifactId(_))) {
                return Err(invalid_payload());
            }
            let inputs = vec![item];
            if tracking {
                Ok(JobSpec::VisionFaceTrack(crate::generated::FaceTrackScenarioSpec { inputs }))
            } else {
                Ok(JobSpec::VisionHeadReconstruct(crate::generated::HeadReconstructScenarioSpec { inputs }))
            }
        }
        "image-upscale" | "video-upscale" => {
            let video = string_field(&object, "type")? == "video-upscale";
            let cloud = video && object.contains_key("targetResolution");
            let kind = if video { MediaKind::Video } else { MediaKind::Image };
            let inputs = parse_media_input_items(field(&object, "inputs")?, &[MediaInputRole::Source], &[kind], DEFAULT_MAX_AUDIO_END_FRAME)?;
            if inputs.len() != 1 { return Err(invalid_payload()); }
            if cloud {
                exact_keys(&object, &["type", "inputs", "targetResolution"])?;
                let target_resolution = required_text_field(&object, "targetResolution", MAX_IDENTIFIER_BYTES)?;
                return Ok(JobSpec::VideoUpscale(MediaUpscaleScenarioSpec { inputs, target_resolution, ..Default::default() }));
            }
            allowed_keys(&object, &["type", "inputs", "scale", "seed"], &["type", "inputs", "scale"])?;
            if !matches!(inputs[0].r#ref.as_ref().and_then(|r| r.source.as_ref()), Some(crate::generated::media_input_ref::Source::ArtifactId(_))) {
                return Err(invalid_payload());
            }
            let scale = optional_integer_field(&object, "scale")?.ok_or_else(invalid_payload)?;
            if scale != 2 && scale != 4 { return Err(invalid_payload()); }
            let seed = optional_integer_field(&object, "seed")?;
            if seed.is_some_and(|value| value < 0 || value > i32::MAX as i64) { return Err(invalid_payload()); }
            let spec = MediaUpscaleScenarioSpec { inputs, scale: scale as u32, seed, ..Default::default() };
            if video { Ok(JobSpec::VideoUpscale(spec)) } else { Ok(JobSpec::ImageUpscale(spec)) }
        }
        "image-face-swap" => {
            exact_keys(&object, &["type", "referenceImageArtifactId", "targetImageArtifactId"])?;
            let reference_image_artifact_id = required_text_field(&object, "referenceImageArtifactId", MAX_IDENTIFIER_BYTES)?;
            let target_image_artifact_id = required_text_field(&object, "targetImageArtifactId", MAX_IDENTIFIER_BYTES)?;
            require_identifier(&reference_image_artifact_id)?;
            require_identifier(&target_image_artifact_id)?;
            Ok(JobSpec::ImageFaceSwap(ImageFaceSwapScenarioSpec { reference_image_artifact_id, target_image_artifact_id }))
        }
        "image-generate" => Ok(JobSpec::ImageGenerate(parse_image_spec(&object)?)),
        "document-layout" | "document-ocr" => {
            let ocr = string_field(&object, "type")? == "document-ocr";
            let keys: &[&str] = if ocr { &["type", "imageArtifactId", "languages"] } else { &["type", "imageArtifactId"] };
            exact_keys(&object, keys)?;
            let image_artifact_id = required_text_field(&object, "imageArtifactId", MAX_IDENTIFIER_BYTES)?;
            require_identifier(&image_artifact_id)?;
            if !ocr { return Ok(JobSpec::DocumentLayout(DocumentLayoutScenarioSpec { image_artifact_id })); }
            let values = object.get("languages").and_then(|v| v.as_array()).ok_or_else(invalid_payload)?;
            if values.is_empty() || values.len() > 8 { return Err(invalid_payload()); }
            let mut languages = Vec::new();
            for value in values {
                let lang = value.as_str().ok_or_else(invalid_payload)?;
                if lang.len() > 32 || !lang.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) ||
                    !lang.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') || languages.iter().any(|s| s == lang) {
                    return Err(invalid_payload());
                }
                languages.push(lang.to_string());
            }
            Ok(JobSpec::DocumentOcr(DocumentOcrScenarioSpec { image_artifact_id, languages }))
        }
        "vision-hand-landmarks" => {
            exact_keys(&object, &["type", "imageArtifactId"])?;
            let image_artifact_id = required_text_field(&object, "imageArtifactId", MAX_IDENTIFIER_BYTES)?;
            require_identifier(&image_artifact_id)?;
            Ok(JobSpec::VisionHandLandmarks(crate::generated::HandLandmarksScenarioSpec { image_artifact_id }))
        }
        "image-normal-map" => {
            allowed_keys(&object, &["type", "imageArtifactId", "convention", "strength"], &["type", "imageArtifactId"])?;
            let image_artifact_id = required_text_field(&object, "imageArtifactId", MAX_IDENTIFIER_BYTES)?;
            require_identifier(&image_artifact_id)?;
            let convention = match object.get("convention") {
                None => crate::generated::NormalMapConvention::Unspecified,
                Some(value) if value.as_str() == Some("opengl") => crate::generated::NormalMapConvention::Opengl,
                Some(value) if value.as_str() == Some("directx") => crate::generated::NormalMapConvention::Directx,
                _ => return Err(invalid_payload()),
            };
            let strength = optional_float_field(&object, "strength", 0.1, 2.0)?;
            Ok(JobSpec::ImageNormalMap(crate::generated::NormalMapScenarioSpec { image_artifact_id, convention: convention as i32, strength }))
        }
        "vision-locate" => {
            exact_keys(&object, &["type", "imageArtifactId", "query", "geometry"])?;
            let image_artifact_id =
                required_text_field(&object, "imageArtifactId", MAX_IDENTIFIER_BYTES)?;
            require_identifier(&image_artifact_id)?;
            let geometry = match string_field(&object, "geometry")? {
                "box" => VisionLocateGeometry::Box,
                "point" => VisionLocateGeometry::Point,
                _ => return Err(invalid_payload()),
            };
            Ok(JobSpec::VisionLocate(VisionLocateScenarioSpec {
                image_artifact_id,
                query: required_text_field(&object, "query", 8 * 1024)?,
                geometry: geometry as i32,
            }))
        }
        "video-generate" => Ok(JobSpec::VideoGenerate(parse_video_spec(&object)?)),
        "speech-synthesize" => Ok(JobSpec::SpeechSynthesize(parse_speech_synthesize_spec(
            &object,
        )?)),
        "speech-transcribe" => Ok(JobSpec::SpeechTranscribe(parse_speech_transcribe_spec(
            &object,
        )?)),
        "audio-separate" => {
            allowed_keys(
                &object,
                &["type", "mimeType", "inputs", "includeInstrumentParts"],
                &["type", "mimeType", "inputs"],
            )?;
            let include_instrument_parts = match object.get("includeInstrumentParts") {
                None => false,
                Some(JsonValue::Bool(value)) => *value,
                Some(_) => return Err(invalid_payload()),
            };
            let mime_type = bounded_token_field(&object, "mimeType", 128)?;
            let inputs = parse_media_input_items(
                field(&object, "inputs")?,
                &[MediaInputRole::Source],
                &[MediaKind::Unspecified, MediaKind::Audio],
                DEFAULT_MAX_AUDIO_END_FRAME,
            )?;
            if inputs.is_empty() {
                return Err(invalid_payload());
            }
            Ok(JobSpec::AudioSeparate(
                crate::generated::AudioSeparateScenarioSpec {
                    mime_type,
                    include_instrument_parts,
                    inputs,
                },
            ))
        }
        "audio-speaker-embed" => {
            allowed_keys(
                &object,
                &["type", "mimeType", "inputs"],
                &["type", "mimeType", "inputs"],
            )?;
            let mime_type = bounded_token_field(&object, "mimeType", 128)?;
            let inputs = parse_media_input_items(
                field(&object, "inputs")?,
                &[MediaInputRole::Source],
                &[MediaKind::Unspecified, MediaKind::Audio],
                SPEAKER_EMBED_MAX_AUDIO_END_FRAME,
            )?;
            if inputs.is_empty() {
                return Err(invalid_payload());
            }
            Ok(JobSpec::AudioSpeakerEmbed(
                crate::generated::AudioSpeakerEmbedScenarioSpec { mime_type, inputs },
            ))
        }
        "voice-create" => Ok(JobSpec::VoiceCreate(parse_voice_create_spec(&object)?)),
        "music-generate" => Ok(JobSpec::MusicGenerate(music::parse(&object)?)),
        "music-transcribe" => Ok(JobSpec::MusicTranscribe(music_transcription::parse(&object)?)),
        "audio-voice-convert" => Ok(JobSpec::AudioVoiceConvert(voice_convert::parse(&object)?)),
        "sound-effect-generate" => {
            allowed_keys(&object, &["type", "prompt", "loop", "durationSeconds", "promptInfluence", "timingCues"], &["type", "prompt"])?;
            let number = |key: &str| object.get(key).map(|v| v.as_f64().filter(|n| n.is_finite()).ok_or_else(invalid_payload)).transpose();
            let duration_seconds = number("durationSeconds")?;
            let prompt_influence = number("promptInfluence")?;
            if duration_seconds.is_some_and(|d| d <= 0.0 || d > 600.0) || prompt_influence.is_some_and(|p| !(0.0..=1.0).contains(&p)) {
                return Err(invalid_payload());
            }
            let prompt = optional_text_field(&object, "prompt", 16384)?;
            let mut timing_cues = Vec::new();
            if let Some(raw) = object.get("timingCues") {
                for entry in raw.as_array().ok_or_else(invalid_payload)? {
                    let cue = entry.as_object().ok_or_else(invalid_payload)?;
                    exact_keys(cue,&["startSeconds","endSeconds","prompt"])?;
                    timing_cues.push(crate::generated::SoundEffectTimingCue {
                        start_seconds:field(cue,"startSeconds")?.as_f64().ok_or_else(invalid_payload)?,
                        end_seconds:field(cue,"endSeconds")?.as_f64().ok_or_else(invalid_payload)?,
                        prompt:required_text_field(cue,"prompt",16384)?,
                    });
                }
            }
            if prompt.trim().is_empty() && timing_cues.is_empty() { return Err(invalid_payload()); }
            Ok(JobSpec::SoundEffectGenerate(SoundEffectGenerateScenarioSpec {
                timing_cues,
                prompt, duration_seconds, r#loop: optional_bool_field(&object, "loop")?.unwrap_or(false), prompt_influence,
            }))
        }
        "world-generate" => {
            allowed_keys(
                &object,
                &["type", "prompt", "displayName", "image"],
                &["type", "displayName"],
            )?;
            let mut inputs = Vec::new();
            if let Some(value) = object.get("image") {
                let fields = value.as_object().ok_or_else(invalid_payload)?;
                exact_keys(fields, &["artifactId", "projection"])?;
                let artifact_id = required_text_field(fields, "artifactId", MAX_IDENTIFIER_BYTES)?;
                require_identifier(&artifact_id)?;
                let projection = match string_field(fields, "projection")? {
                    "ordinary" => WorldImageProjection::Ordinary,
                    "equirectangular-360" => WorldImageProjection::Equirectangular360,
                    _ => return Err(invalid_payload()),
                };
                inputs.push(MediaInputItem {
                    role: MediaInputRole::Source as i32,
                    r#ref: Some(MediaInputRef {
                        source: Some(MediaInputRefSource::ArtifactId(artifact_id)),
                        display_name: String::new(),
                    }),
                    attributes: Some(MediaInputAttributes {
                        world_projection: projection as i32,
                        ..Default::default()
                    }),
                    media_kind: MediaKind::Image as i32,
                });
            }
            let prompt = optional_present_text_field(&object, "prompt", MAX_PROMPT_BYTES)?;
            if inputs.is_empty() && prompt.trim().is_empty() {
                return Err(invalid_payload());
            }
            Ok(JobSpec::WorldGenerate(WorldGenerateScenarioSpec {
                display_name: optional_text_field(&object, "displayName", 256)?,
                text_prompt: prompt,
                tags: Vec::new(),
                seed: 0,
                inputs,
            }))
        }
        _ => Err(invalid_payload()),
    }
}

const DEFAULT_MAX_AUDIO_END_FRAME: u64 = 57_600_000;
const SPEAKER_EMBED_MAX_AUDIO_END_FRAME: u64 = 9_007_199_254_740_991;

fn parse_audio_frame_value(value: &JsonValue) -> Result<u64, LocalAppOperationError> {
    if let Some(frame) = value.as_u64() {
        return Ok(frame);
    }
    if let Some(raw) = value.as_str() {
        if raw == "0"
            || (!raw.is_empty()
                && !raw.starts_with('0')
                && raw.bytes().all(|byte| byte.is_ascii_digit()))
        {
            return raw.parse::<u64>().map_err(|_| invalid_payload());
        }
    }
    Err(invalid_payload())
}

fn parse_media_input_role(raw: &str) -> Result<MediaInputRole, LocalAppOperationError> {
    match raw {
        "source" => Ok(MediaInputRole::Source),
        "reference" => Ok(MediaInputRole::Reference),
        "mask" => Ok(MediaInputRole::Mask),
        "markup" => Ok(MediaInputRole::Markup),
        "control" => Ok(MediaInputRole::Control),
        "identity" => Ok(MediaInputRole::Identity),
        "performance" => Ok(MediaInputRole::Performance),
        "first_frame" => Ok(MediaInputRole::FirstFrame),
        "last_frame" => Ok(MediaInputRole::LastFrame),
        "score" => Ok(MediaInputRole::Score),
        _ => Err(invalid_payload()),
    }
}

fn parse_media_kind(raw: &str) -> Result<MediaKind, LocalAppOperationError> {
    match raw {
        "image" => Ok(MediaKind::Image),
        "video" => Ok(MediaKind::Video),
        "audio" => Ok(MediaKind::Audio),
        "document" => Ok(MediaKind::Document),
        "score" => Ok(MediaKind::Score),
        _ => Err(invalid_payload()),
    }
}

fn parse_image_control_type(value: &JsonValue) -> Result<ImageControlType, LocalAppOperationError> {
    match value.as_str() {
        Some("openpose") => Ok(ImageControlType::Openpose),
        Some("depth") => Ok(ImageControlType::Depth),
        Some("scribble") => Ok(ImageControlType::Scribble),
        Some("canny") => Ok(ImageControlType::Canny),
        Some("normal") => Ok(ImageControlType::Normal),
        Some("segment") => Ok(ImageControlType::Segment),
        Some("tile") => Ok(ImageControlType::Tile),
        Some("repaint") => Ok(ImageControlType::Repaint),
        _ => Err(invalid_payload()),
    }
}

fn parse_media_input_attributes(
    value: &JsonValue,
    max_end_frame: u64,
) -> Result<MediaInputAttributes, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    allowed_keys(
        object,
        &[
            "controlType",
            "strength",
            "audioRange",
            "transcriptText",
            "worldProjection",
            "azimuthDegrees",
            "scoreFormat",
        ],
        &[],
    )?;
    let control_type = match object.get("controlType") {
        None => ImageControlType::Unspecified,
        Some(v) => parse_image_control_type(v)?,
    };
    let strength = optional_float_field(object, "strength", 0.0, 2.0)?;
    let audio_range = object
        .get("audioRange")
        .map(|v| {
            let r = v.as_object().ok_or_else(invalid_payload)?;
            exact_keys(r, &["startFrame", "endFrame"])?;
            let start_frame = parse_audio_frame_value(field(r, "startFrame")?)?;
            let end_frame = parse_audio_frame_value(field(r, "endFrame")?)?;
            if end_frame <= start_frame || end_frame > max_end_frame {
                return Err(invalid_payload());
            }
            Ok(AudioFrameRange {
                start_frame,
                end_frame,
            })
        })
        .transpose()?;
    let transcript_text = optional_present_text_field(object, "transcriptText", MAX_PROMPT_BYTES)?;
    let world_projection = match object.get("worldProjection") {
        None => WorldImageProjection::Unspecified,
        Some(v) => match v.as_str() {
            Some("ordinary") => WorldImageProjection::Ordinary,
            Some("equirectangular-360") => WorldImageProjection::Equirectangular360,
            _ => return Err(invalid_payload()),
        },
    };
    let azimuth_degrees = optional_integer_field(object, "azimuthDegrees")?
        .map(|v| {
            if !(-360..=360).contains(&v) {
                return Err(invalid_payload());
            }
            Ok(v as i32)
        })
        .transpose()?;
    let score_format = match object.get("scoreFormat") {
        None => MusicScoreFormat::Unspecified,
        Some(v) => match v.as_str() {
            Some("abc") => MusicScoreFormat::Abc,
            Some("midi") => MusicScoreFormat::Midi,
            _ => return Err(invalid_payload()),
        },
    };
    Ok(MediaInputAttributes {
        control_type: control_type as i32,
        strength,
        audio_range,
        transcript_text,
        world_projection: world_projection as i32,
        azimuth_degrees,
        score_format: score_format as i32,
    })
}

fn parse_media_input_item(
    value: &JsonValue,
    allowed_roles: &[MediaInputRole],
    allowed_media_kinds: &[MediaKind],
    max_end_frame: u64,
) -> Result<MediaInputItem, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    allowed_keys(
        object,
        &["role", "ref", "attributes", "mediaKind"],
        &["role", "ref"],
    )?;
    let role = parse_media_input_role(string_field(object, "role")?)?;
    if !allowed_roles.contains(&role) {
        return Err(invalid_payload());
    }
    let ref_object = field(object, "ref")?.as_object().ok_or_else(invalid_payload)?;
    allowed_keys(ref_object, &["artifactId", "httpsUrl", "displayName"], &[])?;
    let has_artifact = ref_object.contains_key("artifactId");
    let has_url = ref_object.contains_key("httpsUrl");
    if has_artifact == has_url {
        return Err(invalid_payload());
    }
    let source = if has_artifact {
        let artifact_id = required_text_field(ref_object, "artifactId", MAX_IDENTIFIER_BYTES)?;
        require_identifier(&artifact_id)?;
        MediaInputRefSource::ArtifactId(artifact_id)
    } else {
        MediaInputRefSource::HttpsUrl(https_url_field(ref_object, "httpsUrl")?)
    };
    let display_name = optional_present_text_field(ref_object, "displayName", MAX_DISPLAY_NAME_BYTES)?;
    if display_name.chars().any(char::is_control) {
        return Err(invalid_payload());
    }
    let media_kind = match object.get("mediaKind") {
        None | Some(JsonValue::Null) => MediaKind::Unspecified,
        Some(v) => parse_media_kind(v.as_str().ok_or_else(invalid_payload)?)?,
    };
    if has_url && media_kind == MediaKind::Unspecified {
        return Err(invalid_payload());
    }
    if !allowed_media_kinds.contains(&media_kind) {
        return Err(invalid_payload());
    }
    let attributes = match object.get("attributes") {
        None | Some(JsonValue::Null) => None,
        Some(v) => Some(parse_media_input_attributes(v, max_end_frame)?),
    };
    if role == MediaInputRole::Control
        && attributes
            .as_ref()
            .is_none_or(|attrs| attrs.control_type == ImageControlType::Unspecified as i32)
    {
        return Err(invalid_payload());
    }
    Ok(MediaInputItem {
        role: role as i32,
        r#ref: Some(MediaInputRef {
            source: Some(source),
            display_name,
        }),
        attributes,
        media_kind: media_kind as i32,
    })
}

fn parse_media_input_items(
    value: &JsonValue,
    allowed_roles: &[MediaInputRole],
    allowed_media_kinds: &[MediaKind],
    max_end_frame: u64,
) -> Result<Vec<MediaInputItem>, LocalAppOperationError> {
    let items = value.as_array().ok_or_else(invalid_payload)?;
    if items.len() > MAX_MEDIA_INPUTS {
        return Err(invalid_payload());
    }
    items
        .iter()
        .map(|item| {
            parse_media_input_item(item, allowed_roles, allowed_media_kinds, max_end_frame)
        })
        .collect()
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r063
fn parse_image_spec(
    object: &Map<String, JsonValue>,
) -> Result<ImageGenerateScenarioSpec, LocalAppOperationError> {
    allowed_keys(
        object,
        &[
            "type",
            "prompt",
            "negativePrompt",
            "n",
            "size",
            "aspectRatio",
            "quality",
            "style",
            "seed",
            "strength",
            "complexity",
            "background",
            "outputFormat",
            "frameCount",
            "frameDurationMs",
            "inputs",
        ],
        &["type", "prompt"],
    )?;
    let prompt = required_text_field(object, "prompt", MAX_PROMPT_BYTES)?;
    let negative_prompt = optional_present_text_field(object, "negativePrompt", MAX_PROMPT_BYTES)?;
    let n = optional_integer_field(object, "n")?;
    let seed = optional_integer_field(object, "seed")?;
    if n.is_some_and(|value| !(0..=16).contains(&value))
        || seed.is_some_and(|value| !(-1..=i32::MAX as i64).contains(&value))
    {
        return Err(invalid_payload());
    }
    let inputs = match object.get("inputs") {
        None => Vec::new(),
        Some(value) => parse_media_input_items(
            value,
            &[
                MediaInputRole::Source,
                MediaInputRole::Reference,
                MediaInputRole::Mask,
                MediaInputRole::Markup,
                MediaInputRole::Control,
            ],
            &[MediaKind::Unspecified, MediaKind::Image],
            DEFAULT_MAX_AUDIO_END_FRAME,
        )?,
    };
    let has_source_or_reference = inputs.iter().any(|item| {
        item.role == MediaInputRole::Source as i32 || item.role == MediaInputRole::Reference as i32
    });
    let strength = optional_float_field(object, "strength", f32::MIN, f32::MAX)?;
    if strength.is_some() && !has_source_or_reference {
        return Err(invalid_payload());
    }
    let complexity = optional_present_text_field(object, "complexity", 16)?;
    let background = optional_present_text_field(object, "background", 16)?;
    let output_format = optional_present_text_field(object, "outputFormat", 16)?;
    let frame_count = optional_integer_field(object, "frameCount")?;
    let frame_duration_ms = optional_integer_field(object, "frameDurationMs")?;
    if !matches!(background.as_str(), "" | "auto" | "transparent" | "opaque")
        || !matches!(complexity.as_str(), "" | "low" | "medium" | "high")
        || !matches!(
            output_format.as_str(),
            "" | "png" | "jpeg" | "webp" | "gif" | "svg"
        )
        || frame_count.is_some_and(|v| !(2..=16).contains(&v))
        || frame_duration_ms.is_some_and(|v| !(20..=2000).contains(&v))
        || ((frame_count.is_some() || frame_duration_ms.is_some()) && output_format != "gif")
    {
        return Err(invalid_payload());
    }
    Ok(ImageGenerateScenarioSpec {
        prompt,
        negative_prompt,
        n: n.map(|value| i32::try_from(value).map_err(|_| invalid_payload()))
            .transpose()?,
        size: optional_present_text_field(object, "size", 128)?,
        aspect_ratio: optional_present_text_field(object, "aspectRatio", 128)?,
        quality: optional_present_text_field(object, "quality", 128)?,
        style: optional_present_text_field(object, "style", 128)?,
        seed,
        strength,
        complexity,
        output_format,
        background,
        frame_count: frame_count.map(|v| v as i32),
        frame_duration_ms: frame_duration_ms.map(|v| v as i32),
        inputs,
    })
}

fn parse_video_spec(
    object: &Map<String, JsonValue>,
) -> Result<VideoGenerateScenarioSpec, LocalAppOperationError> {
    allowed_keys(
        object,
        &[
            "type",
            "prompt",
            "negativePrompt",
            "mode",
            "inputs",
            "options",
        ],
        &["type", "mode", "options"],
    )?;
    let prompt = optional_present_text_field(object, "prompt", MAX_PROMPT_BYTES)?;
    let negative_prompt = optional_present_text_field(object, "negativePrompt", MAX_PROMPT_BYTES)?;
    let mode = match string_field(object, "mode")? {
        "t2v" => VideoMode::T2v,
        "i2v-first-frame" => VideoMode::I2vFirstFrame,
        "i2v-first-last" => VideoMode::I2vFirstLast,
        "i2v-reference" => VideoMode::I2vReference,
        _ => return Err(invalid_payload()),
    } as i32;
    let inputs = match object.get("inputs") {
        None => Vec::new(),
        Some(value) => parse_media_input_items(
            value,
            &[
                MediaInputRole::Source,
                MediaInputRole::Reference,
                MediaInputRole::FirstFrame,
                MediaInputRole::LastFrame,
            ],
            &[
                MediaKind::Unspecified,
                MediaKind::Image,
                MediaKind::Video,
                MediaKind::Audio,
            ],
            DEFAULT_MAX_AUDIO_END_FRAME,
        )?,
    };
    if prompt.is_empty() && inputs.is_empty() {
        return Err(invalid_payload());
    }
    let options_object = field(object, "options")?
        .as_object()
        .ok_or_else(invalid_payload)?;
    allowed_keys(
        options_object,
        &[
            "resolution",
            "ratio",
            "durationSeconds",
            "frames",
            "fps",
            "seed",
            "cameraFixed",
            "watermark",
            "generateAudio",
            "draft",
            "returnLastFrame",
        ],
        &["resolution", "ratio"],
    )?;
    let duration_seconds = optional_integer_field(options_object, "durationSeconds")?;
    let frames = optional_integer_field(options_object, "frames")?;
    let fps = optional_integer_field(options_object, "fps")?;
    let seed = optional_integer_field(options_object, "seed")?;
    if duration_seconds.is_some_and(|value| !(-1..=600).contains(&value))
        || frames.is_some_and(|value| !(0..=100_000).contains(&value))
        || fps.is_some_and(|value| !(0..=120).contains(&value))
        || seed.is_some_and(|value| !(-1..=4_294_967_295).contains(&value))
    {
        return Err(invalid_payload());
    }
    Ok(VideoGenerateScenarioSpec {
        prompt,
        negative_prompt,
        mode,
        options: Some(VideoGenerationOptions {
            resolution: bounded_token_field(options_object, "resolution", 64)?,
            ratio: bounded_token_field(options_object, "ratio", 64)?,
            duration_seconds: optional_i32(duration_seconds)?,
            frames: optional_i32(frames)?,
            fps: optional_i32(fps)?,
            seed,
            camera_fixed: optional_bool_field(options_object, "cameraFixed")?,
            watermark: optional_bool_field(options_object, "watermark")?,
            generate_audio: optional_bool_field(options_object, "generateAudio")?,
            draft: optional_bool_field(options_object, "draft")?,
            service_tier: String::new(),
            execution_expires_after_seconds: 0,
            return_last_frame: optional_bool_field(options_object, "returnLastFrame")?,
        }),
        inputs,
    })
}

fn parse_speech_synthesize_spec(
    object: &Map<String, JsonValue>,
) -> Result<SpeechSynthesizeScenarioSpec, LocalAppOperationError> {
    allowed_keys(
        object,
        &[
            "type",
            "text",
            "language",
            "audioFormat",
            "sampleRateHz",
            "speed",
            "pitch",
            "volume",
            "emotion",
            "voiceRef",
            "timingMode",
            "voiceRenderHints",
            "inputs",
        ],
        &[
            "type",
            "text",
            "language",
            "audioFormat",
            "emotion",
            "voiceRef",
            "timingMode",
            "voiceRenderHints",
        ],
    )?;
    let sample_rate_hz = optional_integer_field(object, "sampleRateHz")?;
    if sample_rate_hz.is_some_and(|value| !(0..=192_000).contains(&value)) {
        return Err(invalid_payload());
    }
    let speed = optional_float_field(object, "speed", 0.0, 4.0)?;
    let pitch = optional_float_field(object, "pitch", -24.0, 24.0)?;
    let volume = optional_float_field(object, "volume", 0.0, 4.0)?;
    let timing_mode = match string_field(object, "timingMode")? {
        "none" => SpeechTimingMode::None,
        "word" => SpeechTimingMode::Word,
        "char" => SpeechTimingMode::Char,
        _ => return Err(invalid_payload()),
    } as i32;
    let inputs = match object.get("inputs") {
        None => Vec::new(),
        Some(value) => parse_media_input_items(
            value,
            &[
                MediaInputRole::Identity,
                MediaInputRole::Performance,
                MediaInputRole::Reference,
            ],
            &[MediaKind::Unspecified, MediaKind::Audio],
            DEFAULT_MAX_AUDIO_END_FRAME,
        )?,
    };
    Ok(SpeechSynthesizeScenarioSpec {
        text: required_text_field(object, "text", MAX_PROMPT_BYTES)?,
        language: bounded_token_field(object, "language", 64)?,
        audio_format: bounded_token_field(object, "audioFormat", 64)?,
        sample_rate_hz: optional_i32(sample_rate_hz)?,
        speed,
        pitch,
        volume,
        emotion: bounded_token_field(object, "emotion", 128)?,
        voice_ref: parse_voice_ref(field(object, "voiceRef")?)?,
        timing_mode,
        voice_render_hints: parse_voice_hints(field(object, "voiceRenderHints")?)?,
        inputs,
    })
}

fn parse_voice_ref(value: &JsonValue) -> Result<Option<VoiceReference>, LocalAppOperationError> {
    if value.is_null() {
        return Ok(None);
    }
    let object = value.as_object().ok_or_else(invalid_payload)?;
    exact_keys(object, &["type", "id"])?;
    let id = required_text_field(object, "id", MAX_IDENTIFIER_BYTES)?;
    let (kind, reference) = match string_field(object, "type")? {
        "preset" => (
            VoiceReferenceKind::Preset,
            VoiceReferenceValue::PresetVoiceId(id),
        ),
        "voice-asset" => (
            VoiceReferenceKind::VoiceAsset,
            VoiceReferenceValue::VoiceAssetId(id),
        ),
        _ => return Err(invalid_payload()),
    };
    Ok(Some(VoiceReference {
        kind: kind as i32,
        reference: Some(reference),
    }))
}

fn parse_voice_hints(
    value: &JsonValue,
) -> Result<Option<VoiceRenderHints>, LocalAppOperationError> {
    if value.is_null() {
        return Ok(None);
    }
    let object = value.as_object().ok_or_else(invalid_payload)?;
    exact_keys(
        object,
        &[
            "stability",
            "similarityBoost",
            "style",
            "useSpeakerBoost",
            "speed",
        ],
    )?;
    Ok(Some(VoiceRenderHints {
        stability: float_field(object, "stability", 0.0, 10.0)?,
        similarity_boost: float_field(object, "similarityBoost", 0.0, 10.0)?,
        style: float_field(object, "style", 0.0, 10.0)?,
        use_speaker_boost: bool_field(object, "useSpeakerBoost")?,
        speed: float_field(object, "speed", 0.0, 10.0)?,
    }))
}

fn parse_speech_transcribe_spec(
    object: &Map<String, JsonValue>,
) -> Result<SpeechTranscribeScenarioSpec, LocalAppOperationError> {
    allowed_keys(
        object,
        &[
            "type",
            "mimeType",
            "language",
            "timestamps",
            "diarization",
            "speakerCount",
            "prompt",
            "inputs",
            "responseFormat",
        ],
        &["type", "mimeType", "inputs"],
    )?;
    let speaker_count = optional_integer_field(object, "speakerCount")?;
    if speaker_count.is_some_and(|value| !(0..=32).contains(&value)) {
        return Err(invalid_payload());
    }
    let mime_type = bounded_token_field(object, "mimeType", 128)?;
    let inputs = parse_media_input_items(
        field(object, "inputs")?,
        &[MediaInputRole::Source],
        &[MediaKind::Unspecified, MediaKind::Audio],
        DEFAULT_MAX_AUDIO_END_FRAME,
    )?;
    if inputs.is_empty() {
        return Err(invalid_payload());
    }
    Ok(SpeechTranscribeScenarioSpec {
        mime_type,
        language: optional_present_text_field(object, "language", 64)?,
        timestamps: optional_bool_field(object, "timestamps")?,
        diarization: optional_bool_field(object, "diarization")?,
        speaker_count: optional_i32(speaker_count)?,
        prompt: optional_present_text_field(object, "prompt", 4 * 1024)?,
        response_format: optional_present_text_field(object, "responseFormat", 64)?,
        inputs,
    })
}

fn parse_voice_create_spec(
    object: &Map<String, JsonValue>,
) -> Result<VoiceCreateScenarioSpec, LocalAppOperationError> {
    let (source, inputs) = match string_field(object, "creationSource")? {
        "reference-audio" => {
            let (reference, items) = parse_voice_reference_audio_source(object)?;
            (VoiceCreateSource::ReferenceAudio(reference), items)
        }
        "text-description" => (
            VoiceCreateSource::TextDescription(parse_voice_text_description_source(object)?),
            Vec::new(),
        ),
        _ => return Err(invalid_payload()),
    };
    Ok(VoiceCreateScenarioSpec {
        source: Some(source),
        inputs,
    })
}

fn parse_voice_reference_audio_source(
    object: &Map<String, JsonValue>,
) -> Result<(VoiceV2vInput, Vec<MediaInputItem>), LocalAppOperationError> {
    exact_keys(
        object,
        &[
            "type",
            "creationSource",
            "inputs",
            "languageHints",
            "preferredName",
            "text",
        ],
    )?;
    let inputs = parse_media_input_items(
        field(object, "inputs")?,
        &[MediaInputRole::Reference, MediaInputRole::Source],
        &[MediaKind::Unspecified, MediaKind::Audio],
        DEFAULT_MAX_AUDIO_END_FRAME,
    )?;
    if inputs.is_empty() || inputs.len() > 4 {
        return Err(invalid_payload());
    }
    Ok((
        VoiceV2vInput {
            language_hints: string_array(field(object, "languageHints")?, 8, 64, false)?,
            preferred_name: bounded_token_field(object, "preferredName", 256)?,
            text: optional_text_field(object, "text", MAX_PROMPT_BYTES)?,
        },
        inputs,
    ))
}

fn parse_voice_text_description_source(
    object: &Map<String, JsonValue>,
) -> Result<VoiceT2vInput, LocalAppOperationError> {
    exact_keys(
        object,
        &[
            "type",
            "creationSource",
            "instructionText",
            "previewText",
            "language",
            "preferredName",
        ],
    )?;
    Ok(VoiceT2vInput {
        instruction_text: required_text_field(object, "instructionText", 8 * 1024)?,
        preview_text: optional_text_field(object, "previewText", 8 * 1024)?,
        language: bounded_token_field(object, "language", 64)?,
        preferred_name: bounded_token_field(object, "preferredName", 256)?,
    })
}

fn project_job_outcomes(job: &LocalAppScenarioJob) -> Result<(Option<&'static str>, Option<&'static str>), LocalAppOperationError> {
    use ScenarioJobSubmissionOutcome as Submission;
    use ScenarioJobStopOutcome as Stop;
    let submission = Submission::try_from(job.submission_outcome).map_err(|_| untrusted())?;
    let stop = Stop::try_from(job.stop_outcome).map_err(|_| untrusted())?;
    let status = ScenarioJobStatus::try_from(job.status).map_err(|_| untrusted())?;
    if status != ScenarioJobStatus::Canceled && stop != Stop::Unspecified { return Err(untrusted()); }
    if submission != Submission::Unspecified {
        let valid = match status {
            ScenarioJobStatus::Submitted | ScenarioJobStatus::Queued => submission == Submission::NotDispatched,
            ScenarioJobStatus::Running => matches!(submission, Submission::Unknown | Submission::Accepted),
            ScenarioJobStatus::Completed => submission == Submission::Accepted,
            ScenarioJobStatus::Failed => true,
            ScenarioJobStatus::Timeout => submission != Submission::Rejected,
            ScenarioJobStatus::Canceled => match submission {
                Submission::NotDispatched => stop == Stop::NotDispatched,
                Submission::Unknown => stop == Stop::Unconfirmed,
                Submission::Accepted | Submission::Rejected => matches!(stop, Stop::Confirmed | Stop::Unconfirmed),
                _ => false,
            },
            _ => false,
        };
        if !valid { return Err(untrusted()); }
        if job.reason_code == crate::generated::ReasonCode::AiProviderTaskCanceled as i32 && (status != ScenarioJobStatus::Canceled || submission != Submission::Accepted || stop != Stop::Confirmed) { return Err(untrusted()); }
        if job.reason_code == crate::generated::ReasonCode::AiProviderTaskExpired as i32 && (status != ScenarioJobStatus::Timeout || submission != Submission::Accepted) { return Err(untrusted()); }
    }
    Ok((match submission {
        Submission::Unspecified => None,
        Submission::NotDispatched => Some("not-dispatched"),
        Submission::Unknown => Some("unknown"),
        Submission::Accepted => Some("accepted"),
        Submission::Rejected => Some("rejected"),
    }, match stop {
        Stop::Unspecified => None,
        Stop::NotDispatched => Some("not-dispatched"),
        Stop::Confirmed => Some("confirmed"),
        Stop::Unconfirmed => Some("unconfirmed"),
    }))
}

fn project_job(job: LocalAppScenarioJob) -> Result<JsonValue, LocalAppOperationError> {
    require_runtime_identifier(&job.job_id)?;
    let (submission_outcome, stop_outcome) = project_job_outcomes(&job)?;
    let scenario_type = match ScenarioType::try_from(job.scenario_type).map_err(|_| untrusted())? {
        ScenarioType::ImageGenerate => "image-generate",
        ScenarioType::ImageFaceSwap => "image-face-swap",
        ScenarioType::ImageUpscale => "image-upscale",
        ScenarioType::VideoUpscale => "video-upscale",
        ScenarioType::VideoPortraitAnimate => "video-portrait-animate",
        ScenarioType::VideoTransform => "video-transform",
        ScenarioType::VideoFaceSwap => "video-face-swap",
        ScenarioType::DocumentLayout => "document-layout",
        ScenarioType::DocumentOcr => "document-ocr",
        ScenarioType::VisionHandLandmarks => "vision-hand-landmarks",
        ScenarioType::VisionHeadReconstruct => "vision-head-reconstruct",
        ScenarioType::VisionFaceTrack => "vision-face-track",
        ScenarioType::ImageNormalMap => "image-normal-map",
        ScenarioType::VisionLocate => "vision-locate",
        ScenarioType::VideoGenerate => "video-generate",
        ScenarioType::SpeechSynthesize => "speech-synthesize",
        ScenarioType::SpeechTranscribe => "speech-transcribe",
        ScenarioType::AudioSeparate => "audio-separate",
        ScenarioType::AudioSpeakerEmbed => "audio-speaker-embed",
        ScenarioType::TextAnnotate => "text-annotate",
        ScenarioType::VoiceCreate => "voice-create",
        ScenarioType::MusicGenerate => "music-generate",
        ScenarioType::MusicTranscribe => "music-transcribe",
        ScenarioType::AudioVoiceConvert => "audio-voice-convert",
        ScenarioType::SoundEffectGenerate => "sound-effect-generate",
        ScenarioType::WorldGenerate => "world-generate",
        _ => return Err(untrusted()),
    };
    let status = match ScenarioJobStatus::try_from(job.status).map_err(|_| untrusted())? {
        ScenarioJobStatus::Submitted => "submitted",
        ScenarioJobStatus::Queued => "queued",
        ScenarioJobStatus::Running => "running",
        ScenarioJobStatus::Completed => "completed",
        ScenarioJobStatus::Failed => "failed",
        ScenarioJobStatus::Canceled => "canceled",
        ScenarioJobStatus::Timeout => "timeout",
        ScenarioJobStatus::Unspecified => return Err(untrusted()),
    };
    if !(0..=100).contains(&job.progress_percent)
        || job.progress_current_step < 0
        || job.progress_total_steps < 0
        || job.progress_current_step > job.progress_total_steps
        || job.reason_detail.len() > MAX_REASON_DETAIL_BYTES
        || (!job.reason_detail.is_empty() && job.reason_detail.trim() != job.reason_detail)
    {
        return Err(untrusted());
    }
    let reason_code = enum_token(
        crate::generated::ReasonCode::try_from(job.reason_code)
            .map_err(|_| untrusted())?
            .as_str_name(),
        "REASON_CODE_",
    );
    valid_optional_runtime_text(&job.trace_id, MAX_TRACE_BYTES)?;
    let interruption = project_execution_interruption(job.interruption)?;
    if (reason_code == "ai-execution-interrupted") != !interruption.is_null()
        || (!interruption.is_null() && status != "failed")
    {
        return Err(untrusted());
    }
    let tracking = scenario_type == "vision-face-track";
    if tracking || scenario_type == "vision-head-reconstruct" {
        let mime = if tracking { "application/json" } else { "model/gltf-binary" };
        match (status, job.artifacts.as_slice()) {
            ("completed", [artifact])
                if artifact.artifact_role == crate::generated::ArtifactRole::Primary as i32
                    && artifact.mime_type == mime
                    && (1..=9_007_199_254_740_991).contains(&artifact.size_bytes)
                    && artifact.sha256.len() == 64
                    && artifact.sha256.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) => {}
            (_, []) if status != "completed" => {}
            _ => return Err(untrusted()),
        }
    }
    let transcription = if let Some(value) = &job.transcription {
        if scenario_type != "speech-transcribe" || status != "completed" {
            return Err(untrusted());
        }
        Some(project_transcription(value)?)
    } else {
        None
    };
    let text_annotation = if scenario_type == "text-annotate" && status == "completed" {
        Some(project_text_annotation(job.text_annotation.as_ref().ok_or_else(untrusted)?)?)
    } else {
        if job.text_annotation.is_some() { return Err(untrusted()); }
        None
    };
    let audio_separation = if scenario_type == "audio-separate" && status == "completed" {
        Some(project_audio_separation(job.audio_separation.as_ref().ok_or_else(untrusted)?, &job.artifacts)?)
    } else {
        if job.audio_separation.is_some() { return Err(untrusted()); }
        None
    };
    let music_generation = if scenario_type == "music-generate" && status == "completed" {
        Some(music::project(job.music_generation.as_ref().ok_or_else(untrusted)?, &job.artifacts)?)
    } else {
        if job.music_generation.is_some() { return Err(untrusted()); }
        None
    };
    let music_transcription = if scenario_type == "music-transcribe" && status == "completed" {
        Some(music_transcription::project(job.music_transcription.as_ref().ok_or_else(untrusted)?, &job.artifacts)?)
    } else {
        if job.music_transcription.is_some() { return Err(untrusted()); }
        None
    };
    let voice_conversion = if scenario_type == "audio-voice-convert" && status == "completed" {
        Some(voice_convert::project(job.voice_conversion.as_ref().ok_or_else(untrusted)?, &job.artifacts)?)
    } else {
        if job.voice_conversion.is_some() { return Err(untrusted()); }
        None
    };
    let mut projected = json!({
        "jobId": job.job_id,
        "scenarioType": scenario_type,
        "status": status,
        "progressPercent": job.progress_percent,
        "progressCurrentStep": job.progress_current_step,
        "progressTotalSteps": job.progress_total_steps,
        "reasonCode": reason_code,
        "reasonDetail": job.reason_detail,
        "artifacts": project_artifacts(job.artifacts)?,
        "traceId": job.trace_id,
        "createdAt": project_timestamp(job.created_at)?,
        "updatedAt": project_timestamp(job.updated_at)?,
    });
    if let Some(value) = submission_outcome { projected["submissionOutcome"] = json!(value); }
    if let Some(value) = stop_outcome { projected["stopOutcome"] = json!(value); }
    if scenario_type == "vision-hand-landmarks" && status == "completed" {
        let result = job.hand_landmarks.as_ref().ok_or_else(untrusted)?;
        require_runtime_identifier(&result.image_artifact_id)?;
        if result.width == 0 || result.height == 0 || u64::from(result.width)*u64::from(result.height) > 16*1024*1024 || result.hands.len() > 2016
            || projected["artifacts"].as_array().map_or(true, |items| !items.is_empty()) { return Err(untrusted()); }
        let mut hands = Vec::with_capacity(result.hands.len());
        for hand in &result.hands {
            if hand.joints.len() != 21 || hand.joints.iter().any(|p| !p.x.is_finite() || !p.y.is_finite()) { return Err(untrusted()); }
            let joints: Vec<_> = hand.joints.iter().map(|p| json!({"x":p.x,"y":p.y})).collect();
            hands.push(json!({"joints":joints}));
        }
        projected["handLandmarks"] = json!({"imageArtifactId":result.image_artifact_id,"width":result.width,"height":result.height,"hands":hands});
    } else if job.hand_landmarks.is_some() { return Err(untrusted()); }
    if scenario_type == "audio-speaker-embed" && status == "completed" {
        let result = job.speaker_embedding.as_ref().ok_or_else(untrusted)?;
        let vector = &result.vector.as_ref().ok_or_else(untrusted)?.values;
        if result.space_id.is_empty() || result.space_id.len() > 128 || result.space_id.trim() != result.space_id
            || vector.is_empty() || vector.len() > 4096 || vector.iter().any(|value| !value.is_finite())
            || !vector.iter().any(|value| *value != 0.0) || projected["artifacts"].as_array().map_or(true, |items| !items.is_empty()) { return Err(untrusted()); }
        projected["speakerEmbedding"] = json!({"vector": vector, "spaceId": result.space_id});
    } else if job.speaker_embedding.is_some() { return Err(untrusted()); }
    if let Some(value) = transcription {
        projected
            .as_object_mut()
            .ok_or_else(untrusted)?
            .insert("transcription".to_string(), value);
    }
    if let Some(value) = text_annotation {
        projected.as_object_mut().ok_or_else(untrusted)?.insert("textAnnotation".into(), value);
    }
    if let Some(value) = music_generation { projected["musicGeneration"] = value; }
    if let Some(value) = music_transcription { projected["musicTranscription"] = value; }
    if let Some(value) = voice_conversion { projected["voiceConversion"] = value; }
    if let Some(value) = audio_separation {
        projected.as_object_mut().ok_or_else(untrusted)?.insert("audioSeparation".into(), value);
    }
    if job.recovery_expires_at.is_some() {
        if !matches!(scenario_type, "music-generate" | "music-transcribe" | "audio-voice-convert" | "voice-create") || !matches!(status, "completed" | "failed" | "canceled" | "timeout") { return Err(untrusted()); }
        projected["recoveryExpiresAt"] = project_timestamp(job.recovery_expires_at)?;
    }
    if job.face_track_summary.is_some() != (tracking && status == "completed") {
        return Err(untrusted());
    }
    if let Some(summary) = job.face_track_summary {
        if !(1..=summary.frame_count).contains(&summary.tracked_count)
            || !(1..=9_007_199_254_740_991).contains(&summary.duration_ms)
        {
            return Err(untrusted());
        }
        projected["faceTrackSummary"] = json!({
            "frameCount": summary.frame_count,
            "trackedCount": summary.tracked_count,
            "durationMs": summary.duration_ms,
        });
    }
    if job.video_face_swap_summary.is_some() != (scenario_type == "video-face-swap" && status == "completed") { return Err(untrusted()); }
    if let Some(summary) = job.video_face_swap_summary {
        if summary.total_frames == 0 || summary.total_frames > 9000 || summary.transformed_frames > summary.total_frames || summary.preserved_frames > summary.total_frames || summary.transformed_frames + summary.preserved_frames != summary.total_frames || summary.duration_us == 0 || summary.duration_us > 300000000 || ![24, 25, 30].contains(&summary.frame_rate) { return Err(untrusted()); }
        projected.as_object_mut().ok_or_else(untrusted)?.insert("videoFaceSwapSummary".to_string(), json!({
            "totalFrames": summary.total_frames, "transformedFrames": summary.transformed_frames,
            "preservedFrames": summary.preserved_frames, "durationUs": summary.duration_us,
            "frameRate": summary.frame_rate, "audioPreserved": summary.audio_preserved,
        }));
    }
    if !interruption.is_null() {
        projected
            .as_object_mut()
            .ok_or_else(untrusted)?
            .insert("interruption".to_string(), interruption);
    }
    if let Some(diagnostic) = job.diagnostic {
        projected
            .as_object_mut()
            .ok_or_else(untrusted)?
            .insert(
                "diagnostic".to_string(),
                crate::grpc_status::project_execution_diagnostic_proto(diagnostic)?,
            );
    }
    Ok(projected)
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
fn document_word_quad(quad: crate::generated::DocumentOcrQuad) -> Result<JsonValue, LocalAppOperationError> {
    let points = [quad.top_left, quad.top_right, quad.bottom_right, quad.bottom_left]
        .map(|p| p.ok_or_else(untrusted));
    let [a, b, c, d] = points;
    let points = [a?, b?, c?, d?];
    let mut result = Map::new();
    for (i, key) in ["topLeft", "topRight", "bottomRight", "bottomLeft"].iter().enumerate() {
        let a = &points[i];
        let b = &points[(i + 1) % 4];
        let c = &points[(i + 2) % 4];
        if !(0.0..=1.0).contains(&a.x) || !(0.0..=1.0).contains(&a.y)
            || (b.x - a.x) * (c.y - b.y) <= (b.y - a.y) * (c.x - b.x) {
            return Err(untrusted());
        }
        result.insert((*key).into(), json!({"x": a.x, "y": a.y}));
    }
    Ok(JsonValue::Object(result))
}

fn document_box(value: Option<VisionLocateBox>) -> Result<JsonValue, LocalAppOperationError> {
    let b = value.ok_or_else(untrusted)?;
    if ![b.x1,b.y1,b.x2,b.y2].iter().all(|v| (0.0..=1.0).contains(v)) || b.x1 >= b.x2 || b.y1 >= b.y2 { return Err(untrusted()); }
    Ok(json!({"x1":b.x1,"y1":b.y1,"x2":b.x2,"y2":b.y2}))
}

fn project_vision_locate(result: VisionLocateResult) -> Result<JsonValue, LocalAppOperationError> {
    require_runtime_identifier(&result.image_artifact_id)?;
    if result.width == 0 || result.height == 0 || prost::Message::encoded_len(&result) > 256 * 1024
    {
        return Err(untrusted());
    }
    let mut locations = Vec::with_capacity(result.locations.len());
    for location in result.locations {
        let mut value = match location.geometry.ok_or_else(untrusted)? {
            crate::generated::vision_location::Geometry::Box(b) => {
                if ![b.x1, b.y1, b.x2, b.y2]
                    .iter()
                    .all(|v| v.is_finite() && (0.0..=1.0).contains(v))
                    || b.x1 >= b.x2
                    || b.y1 >= b.y2
                {
                    return Err(untrusted());
                }
                json!({"type":"box", "x1":b.x1, "y1":b.y1, "x2":b.x2, "y2":b.y2})
            }
            crate::generated::vision_location::Geometry::Point(p) => {
                if ![p.x, p.y]
                    .iter()
                    .all(|v| v.is_finite() && (0.0..=1.0).contains(v))
                {
                    return Err(untrusted());
                }
                json!({"type":"point", "x":p.x, "y":p.y})
            }
        };
        if let Some(label) = location.label {
            value
                .as_object_mut()
                .ok_or_else(untrusted)?
                .insert("label".to_string(), json!(label));
        }
        locations.push(value);
    }
    let projected = json!({"imageArtifactId":result.image_artifact_id, "width":result.width, "height":result.height, "locations":locations});
    Ok(projected)
}

fn project_artifacts(
    artifacts: Vec<LocalAppScenarioArtifact>,
) -> Result<Vec<JsonValue>, LocalAppOperationError> {
    if artifacts.len() > MAX_ARTIFACTS {
        return Err(untrusted());
    }
    artifacts
        .into_iter()
        .map(|artifact| {
            require_runtime_identifier(&artifact.artifact_id)?;
            if !valid_mime(&artifact.mime_type)
                || artifact.bytes.len() > MAX_ARTIFACT_BYTES
                || artifact.size_bytes < 0
                || artifact.duration_ms < 0
                || artifact.width < 0
                || artifact.height < 0
                || artifact.sample_rate_hz < 0
                || artifact.channels < 0
                || (artifact.frame_count > 0 && (!artifact.mime_type.starts_with("audio/") || artifact.sample_rate_hz <= 0 || artifact.channels <= 0 || artifact.frame_count > 9_007_199_254_740_991))
                || artifact.sha256.len() > 128
                || artifact.sha256.trim() != artifact.sha256
                || (artifact.seed.is_some() && !artifact.mime_type.starts_with("image/"))
                || artifact.seed.is_some_and(|value| value < 0)
                || (!artifact.bytes.is_empty()
                    && artifact.size_bytes as usize != artifact.bytes.len())
            {
                return Err(untrusted());
            }
            let mut projected = json!({
                "artifactId": artifact.artifact_id,
                "mimeType": artifact.mime_type,
                "bytes": base64_bytes_output(&artifact.bytes),
                "sizeBytes": artifact.size_bytes,
                "sha256": artifact.sha256,
                "durationMs": artifact.duration_ms,
                "width": artifact.width,
                "height": artifact.height,
                "sampleRateHz": artifact.sample_rate_hz,
                "channels": artifact.channels,
            });
            if let Some(seed) = artifact.seed {
                projected
                    .as_object_mut()
                    .ok_or_else(untrusted)?
                    .insert("seed".to_string(), json!(seed));
            }
            match crate::generated::ArtifactRole::try_from(artifact.artifact_role) {
                Ok(crate::generated::ArtifactRole::Unspecified) => {}
                Ok(crate::generated::ArtifactRole::Primary) => projected["artifactRole"] = json!("primary"),
                Ok(crate::generated::ArtifactRole::Preview) => projected["artifactRole"] = json!("preview"),
                Err(_) => return Err(untrusted()),
            }
            if artifact.frame_count > 0 {
                projected["frameCount"] = json!(artifact.frame_count);
            }
            if let Some(alignment) = artifact.speech_alignment {
                if !artifact.mime_type.starts_with("audio/") || alignment.tokens.is_empty() {
                    return Err(untrusted());
                }
                let unit = match alignment.unit { 1 => "word", 2 => "char", _ => return Err(untrusted()) };
                let (mut previous_start, mut previous_end) = (0_i64, 0_i64);
                let mut tokens = Vec::with_capacity(alignment.tokens.len());
                for token in alignment.tokens {
                    if token.token.is_empty() || token.start_ms < previous_start || token.end_ms < previous_end || token.end_ms < token.start_ms || token.end_ms > 9_007_199_254_740_991 {
                        return Err(untrusted());
                    }
                    previous_start = token.start_ms; previous_end = token.end_ms;
                    tokens.push(json!({"token": token.token, "startMs": token.start_ms, "endMs": token.end_ms}));
                }
                projected["speechAlignment"] = json!({"unit": unit, "tokens": tokens});
            }
            Ok(projected)
        })
        .collect()
}

fn project_voice_asset(asset: LocalAppVoiceAsset) -> Result<JsonValue, LocalAppOperationError> {
    require_runtime_identifier(&asset.voice_asset_id)?;
    let creation_source =
        match VoiceCreationSource::try_from(asset.creation_source).map_err(|_| untrusted())? {
            VoiceCreationSource::ReferenceAudio => "reference-audio",
            VoiceCreationSource::TextDescription => "text-description",
            VoiceCreationSource::Unspecified => return Err(untrusted()),
        };
    let status = match VoiceAssetStatus::try_from(asset.status).map_err(|_| untrusted())? {
        VoiceAssetStatus::Active => "active",
        VoiceAssetStatus::Expired => "expired",
        VoiceAssetStatus::Deleted => "deleted",
        VoiceAssetStatus::Failed => "failed",
        VoiceAssetStatus::Unspecified => return Err(untrusted()),
    };
    Ok(json!({
        "voiceAssetId": asset.voice_asset_id,
        "creationSource": creation_source,
        "status": status,
        "createdAt": project_timestamp(asset.created_at)?,
        "updatedAt": project_timestamp(asset.updated_at)?,
        "expiresAt": project_timestamp(asset.expires_at)?,
    }))
}

fn project_voice_asset_reference(
    reference: VoiceReference,
) -> Result<JsonValue, LocalAppOperationError> {
    if VoiceReferenceKind::try_from(reference.kind).map_err(|_| untrusted())?
        != VoiceReferenceKind::VoiceAsset
    {
        return Err(untrusted());
    }
    let voice_asset_id = match reference.reference.ok_or_else(untrusted)? {
        VoiceReferenceValue::VoiceAssetId(value) => value,
        _ => return Err(untrusted()),
    };
    require_runtime_identifier(&voice_asset_id)?;
    Ok(json!({
        "kind": "voice_asset_id",
        "voiceAssetId": voice_asset_id,
    }))
}

fn validate_voice_asset_reference_pair(
    asset: Option<&LocalAppVoiceAsset>,
    reference: Option<&VoiceReference>,
) -> Result<(), LocalAppOperationError> {
    match (asset, reference) {
        (None, None) => Ok(()),
        (Some(asset), Some(reference)) => {
            if VoiceReferenceKind::try_from(reference.kind).map_err(|_| untrusted())?
                != VoiceReferenceKind::VoiceAsset
            {
                return Err(untrusted());
            }
            match reference.reference.as_ref() {
                Some(VoiceReferenceValue::VoiceAssetId(value))
                    if value == &asset.voice_asset_id =>
                {
                    Ok(())
                }
                _ => Err(untrusted()),
            }
        }
        _ => Err(untrusted()),
    }
}

fn validate_voice_job_result(
    job: &LocalAppScenarioJob,
    asset: Option<&LocalAppVoiceAsset>,
    reference: Option<&VoiceReference>,
) -> Result<(), LocalAppOperationError> {
    validate_voice_asset_reference_pair(asset, reference)?;
    if asset.is_some_and(|value| value.status != VoiceAssetStatus::Active as i32) {
        return Err(untrusted());
    }
    let completed_voice = job.scenario_type == ScenarioType::VoiceCreate as i32
        && job.status == ScenarioJobStatus::Completed as i32;
    if completed_voice != asset.is_some() {
        return Err(untrusted());
    }
    Ok(())
}

fn project_job_event(event: LocalAppScenarioJobEvent) -> Result<JsonValue, LocalAppOperationError> {
    if event.sequence == 0 {
        return Err(untrusted());
    }
    valid_optional_runtime_text(&event.trace_id, MAX_TRACE_BYTES)?;
    let event_type =
        match ScenarioJobEventType::try_from(event.event_type).map_err(|_| untrusted())? {
            ScenarioJobEventType::ScenarioJobEventSubmitted => "submitted",
            ScenarioJobEventType::ScenarioJobEventQueued => "queued",
            ScenarioJobEventType::ScenarioJobEventRunning => "running",
            ScenarioJobEventType::ScenarioJobEventCompleted => "completed",
            ScenarioJobEventType::ScenarioJobEventFailed => "failed",
            ScenarioJobEventType::ScenarioJobEventCanceled => "canceled",
            ScenarioJobEventType::ScenarioJobEventTimeout => "timeout",
            ScenarioJobEventType::Unspecified => return Err(untrusted()),
        };
    Ok(json!({
        "eventType": event_type,
        "sequence": event.sequence.to_string(),
        "traceId": event.trace_id,
        "timestamp": project_timestamp(event.timestamp)?,
        "job": project_job(event.job.ok_or_else(untrusted)?)?,
    }))
}

fn project_text_turn_event(
    event: crate::generated::StreamLocalAppTextTurnEvent,
    expected_sequence: u64,
    total_delta_bytes: &mut usize,
) -> Result<JsonValue, LocalAppOperationError> {
    if event.sequence != expected_sequence {
        return Err(untrusted());
    }
    valid_runtime_text(&event.trace_id, MAX_TRACE_BYTES)?;
    match event.payload.ok_or_else(untrusted)? {
        TextTurnPayload::ReasoningSummary(value) => {
            if value.text.len() > 64 * 1024 || value.text.is_empty() && !value.item_completed {
                return Err(untrusted());
            }
            *total_delta_bytes = total_delta_bytes.checked_add(value.text.len()).filter(|total| *total <= 256 * 1024).ok_or_else(untrusted)?;
            Ok(json!({"type": "reasoning-summary", "sequence": event.sequence.to_string(), "traceId": event.trace_id, "itemIndex": value.item_index, "text": value.text, "itemCompleted": value.item_completed}))
        }
        TextTurnPayload::Delta(value) => {
            if value.text.is_empty() || value.text.len() > 64 * 1024 {
                return Err(untrusted());
            }
            *total_delta_bytes = total_delta_bytes
                .checked_add(value.text.len())
                .filter(|total| *total <= 256 * 1024)
                .ok_or_else(untrusted)?;
            Ok(
                json!({"type": "delta", "sequence": event.sequence.to_string(), "traceId": event.trace_id, "text": value.text, "itemIndex": value.item_index}),
            )
        }
        TextTurnPayload::ToolCall(value) => {
            let call = value.tool_call.ok_or_else(untrusted)?;
            let bytes = prost::Message::encoded_len(&call);
            let call = text_behavior::project_tool_call(call)?;
            *total_delta_bytes = total_delta_bytes.checked_add(bytes).filter(|total| *total <= 256 * 1024).ok_or_else(untrusted)?;
            Ok(json!({"type": "tool-call", "sequence": event.sequence.to_string(), "traceId": event.trace_id, "itemIndex": value.item_index, "toolCall": call}))
        }
        TextTurnPayload::ReasoningContinuity(value) => {
            let carrier = value.carrier.ok_or_else(untrusted)?;
            let bytes = prost::Message::encoded_len(&carrier);
            let carrier = text_behavior::project_continuity(carrier)?;
            *total_delta_bytes = total_delta_bytes.checked_add(bytes).filter(|total| *total <= 256 * 1024).ok_or_else(untrusted)?;
            Ok(json!({"type": "reasoning-continuity", "sequence": event.sequence.to_string(), "traceId": event.trace_id, "itemIndex": value.item_index, "carrier": carrier}))
        }
        TextTurnPayload::Completed(value) => {
            let finish_reason = text_behavior::finish_reason(value.finish_reason)?;
            let mut result = json!({"type": "completed", "sequence": event.sequence.to_string(), "traceId": event.trace_id, "finishReason": finish_reason});
            if let Some(config) = value.configuration {
                if !app_ai_config::is_valid_slot_id(&config.slot_id)
                    || config.revision.trim().is_empty()
                {
                    return Err(untrusted());
                }
                let mut fact = json!({"slotId": config.slot_id, "revision": config.revision});
                if let Some(id) = config.local_loadout_ref {
                    fact["localLoadoutRef"] = json!(id);
                }
                if let Some(rev) = config.local_loadout_revision {
                    fact["localLoadoutRevision"] = json!(rev);
                }
                result["configuration"] = fact;
            }
            if let Some(usage) = value.usage {
                result["usage"] = text_behavior::project_token_usage(usage)?;
            }
            Ok(result)
        }
        TextTurnPayload::Failed(LocalAppTextTurnFailed {
            reason_code,
            action_hint,
            interruption,
            diagnostic,
        }) => {
            let reason =
                crate::generated::ReasonCode::try_from(reason_code).map_err(|_| untrusted())?;
            if reason == crate::generated::ReasonCode::Unspecified {
                return Err(untrusted());
            }
            valid_optional_runtime_text(&action_hint, MAX_ACTION_HINT_BYTES)?;
            let interruption = project_text_turn_interruption(reason, interruption)?;
            let mut result = json!({
                "type": "failed",
                "sequence": event.sequence.to_string(),
                "traceId": event.trace_id,
                "reasonCode": enum_token(reason.as_str_name(), "REASON_CODE_"),
                "actionHint": action_hint,
                "interruption": interruption,
            });
            if let Some(diagnostic) = diagnostic {
                result["diagnostic"] =
                    crate::grpc_status::project_execution_diagnostic_proto(diagnostic)?;
            }
            Ok(result)
        }
    }
}

fn project_text_turn_interruption(
    reason: crate::generated::ReasonCode,
    value: Option<ExecutionInterruption>,
) -> Result<JsonValue, LocalAppOperationError> {
    if reason == crate::generated::ReasonCode::AiExecutionInterrupted {
        let projected = project_execution_interruption(value)?;
        if projected.is_null() {
            return Err(untrusted());
        }
        return Ok(projected);
    }
    let Some(value) = value else {
        return Ok(JsonValue::Null);
    };
    let cause = ExecutionInterruptionCause::try_from(value.cause).map_err(|_| untrusted())?;
    let disposition = ExecutionResubmitDisposition::try_from(value.resubmit_disposition)
        .map_err(|_| untrusted())?;
    if cause != ExecutionInterruptionCause::Unspecified
        || disposition != ExecutionResubmitDisposition::OutcomeUncertain
    {
        return Err(untrusted());
    }
    Ok(json!({"cause": "unspecified", "resubmitDisposition": "outcome-uncertain"}))
}

fn project_execution_interruption(
    value: Option<ExecutionInterruption>,
) -> Result<JsonValue, LocalAppOperationError> {
    let Some(value) = value else {
        return Ok(JsonValue::Null);
    };
    let cause = ExecutionInterruptionCause::try_from(value.cause).map_err(|_| untrusted())?;
    let disposition = ExecutionResubmitDisposition::try_from(value.resubmit_disposition)
        .map_err(|_| untrusted())?;
    if cause != ExecutionInterruptionCause::RuntimeRestart
        || !matches!(disposition, ExecutionResubmitDisposition::CallerMayResubmit | ExecutionResubmitDisposition::OutcomeUncertain)
    {
        return Err(untrusted());
    }
    Ok(json!({"cause": "runtime-restart", "resubmitDisposition": if disposition == ExecutionResubmitDisposition::OutcomeUncertain { "outcome-uncertain" } else { "caller-may-resubmit" }}))
}

fn project_timestamp(
    value: Option<prost_types::Timestamp>,
) -> Result<JsonValue, LocalAppOperationError> {
    let Some(value) = value else {
        return Ok(JsonValue::Null);
    };
    if !(0..1_000_000_000).contains(&value.nanos) {
        return Err(untrusted());
    }
    Ok(json!({"seconds": value.seconds.to_string(), "nanos": value.nanos}))
}

fn enum_token(value: &str, prefix: &str) -> String {
    value
        .strip_prefix(prefix)
        .unwrap_or(value)
        .to_ascii_lowercase()
        .replace('_', "-")
}

fn exact_object(value: JsonValue) -> Result<Map<String, JsonValue>, LocalAppOperationError> {
    value.as_object().cloned().ok_or_else(invalid_payload)
}

fn exact_keys(
    object: &Map<String, JsonValue>,
    keys: &[&str],
) -> Result<(), LocalAppOperationError> {
    allowed_keys(object, keys, keys)
}

fn allowed_keys(
    object: &Map<String, JsonValue>,
    allowed: &[&str],
    required: &[&str],
) -> Result<(), LocalAppOperationError> {
    if object.keys().any(|key| !allowed.contains(&key.as_str()))
        || required.iter().any(|key| !object.contains_key(*key))
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn field<'a>(
    object: &'a Map<String, JsonValue>,
    key: &str,
) -> Result<&'a JsonValue, LocalAppOperationError> {
    object.get(key).ok_or_else(invalid_payload)
}

fn string_field<'a>(
    object: &'a Map<String, JsonValue>,
    key: &str,
) -> Result<&'a str, LocalAppOperationError> {
    field(object, key)?.as_str().ok_or_else(invalid_payload)
}

fn required_text_field(
    object: &Map<String, JsonValue>,
    key: &str,
    maximum: usize,
) -> Result<String, LocalAppOperationError> {
    let value = string_field(object, key)?;
    if value.is_empty() || value.trim() != value || value.len() > maximum || value.contains('\0') {
        return Err(invalid_payload());
    }
    Ok(value.to_string())
}

fn optional_text_field(
    object: &Map<String, JsonValue>,
    key: &str,
    maximum: usize,
) -> Result<String, LocalAppOperationError> {
    let value = string_field(object, key)?;
    require_optional_trimmed_text(value, maximum)?;
    Ok(value.to_string())
}

fn optional_present_text_field(
    object: &Map<String, JsonValue>,
    key: &str,
    maximum: usize,
) -> Result<String, LocalAppOperationError> {
    object
        .get(key)
        .map(|_| optional_text_field(object, key, maximum))
        .transpose()
        .map(|value| value.unwrap_or_default())
}

fn bounded_token_field(
    object: &Map<String, JsonValue>,
    key: &str,
    maximum: usize,
) -> Result<String, LocalAppOperationError> {
    optional_text_field(object, key, maximum)
}

fn optional_integer_field(
    object: &Map<String, JsonValue>,
    key: &str,
) -> Result<Option<i64>, LocalAppOperationError> {
    object
        .get(key)
        .map(|value| value.as_i64().ok_or_else(invalid_payload))
        .transpose()
}

fn optional_i32(value: Option<i64>) -> Result<Option<i32>, LocalAppOperationError> {
    value
        .map(|entry| i32::try_from(entry).map_err(|_| invalid_payload()))
        .transpose()
}

fn bool_field(object: &Map<String, JsonValue>, key: &str) -> Result<bool, LocalAppOperationError> {
    field(object, key)?.as_bool().ok_or_else(invalid_payload)
}

fn optional_bool_field(
    object: &Map<String, JsonValue>,
    key: &str,
) -> Result<Option<bool>, LocalAppOperationError> {
    object
        .get(key)
        .map(|value| value.as_bool().ok_or_else(invalid_payload))
        .transpose()
}

fn float_field(
    object: &Map<String, JsonValue>,
    key: &str,
    minimum: f32,
    maximum: f32,
) -> Result<f32, LocalAppOperationError> {
    let value = field(object, key)?.as_f64().ok_or_else(invalid_payload)?;
    if !value.is_finite() || value < minimum as f64 || value > maximum as f64 {
        return Err(invalid_payload());
    }
    Ok(value as f32)
}

fn optional_float_field(
    object: &Map<String, JsonValue>,
    key: &str,
    minimum: f32,
    maximum: f32,
) -> Result<Option<f32>, LocalAppOperationError> {
    object
        .get(key)
        .map(|_| float_field(object, key, minimum, maximum))
        .transpose()
}

fn string_array(
    value: &JsonValue,
    max_items: usize,
    max_bytes: usize,
    allow_empty: bool,
) -> Result<Vec<String>, LocalAppOperationError> {
    let values = value.as_array().ok_or_else(invalid_payload)?;
    if values.len() > max_items {
        return Err(invalid_payload());
    }
    values
        .iter()
        .map(|value| {
            let text = value.as_str().ok_or_else(invalid_payload)?;
            if text.len() > max_bytes
                || text.trim() != text
                || text.contains('\0')
                || (!allow_empty && text.is_empty())
            {
                return Err(invalid_payload());
            }
            Ok(text.to_string())
        })
        .collect()
}

fn https_url_field(
    object: &Map<String, JsonValue>,
    key: &str,
) -> Result<String, LocalAppOperationError> {
    let value = required_text_field(object, key, MAX_URI_BYTES)?;
    if !is_https_url(&value) {
        return Err(invalid_payload());
    }
    Ok(value)
}

fn is_https_url(value: &str) -> bool {
    url::Url::parse(value).ok().is_some_and(|parsed| {
        parsed.scheme() == "https"
            && parsed.host_str().is_some()
            && parsed.username().is_empty()
            && parsed.password().is_none()
    })
}

fn require_identifier(value: &str) -> Result<(), LocalAppOperationError> {
    if value.is_empty()
        || value.len() > MAX_IDENTIFIER_BYTES
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn require_runtime_identifier(value: &str) -> Result<(), LocalAppOperationError> {
    require_identifier(value).map_err(|_| untrusted())
}

fn require_optional_trimmed_text(
    value: &str,
    maximum: usize,
) -> Result<(), LocalAppOperationError> {
    if value.len() > maximum || value.contains('\0') || (!value.is_empty() && value.trim() != value)
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn valid_runtime_text(value: &str, maximum: usize) -> Result<(), LocalAppOperationError> {
    if value.is_empty()
        || value.len() > maximum
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err(untrusted());
    }
    Ok(())
}

fn valid_optional_runtime_text(value: &str, maximum: usize) -> Result<(), LocalAppOperationError> {
    if value.len() > maximum
        || (!value.is_empty() && (value.trim() != value || value.chars().any(char::is_control)))
    {
        return Err(untrusted());
    }
    Ok(())
}

fn valid_mime(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.trim() == value
        && value.contains('/')
        && !value.chars().any(char::is_control)
}

fn valid_upload_mime(value: &str) -> bool {
    matches!(
        value,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "audio/wav" | "audio/mpeg" | "audio/flac" | "audio/ogg" | "audio/mp4" | "audio/aac" | "audio/webm" | "audio/midi"
            | "video/mp4" | "video/webm" | "video/quicktime" | "application/pdf" | "text/vnd.abc"
    )
}

fn valid_page_token(value: &str) -> bool {
    value.len() <= 10 && value.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_outcomes_preserve_uncertainty_and_reject_false_stop() {
        let mut job = LocalAppScenarioJob { status: ScenarioJobStatus::Timeout as i32,
            submission_outcome: ScenarioJobSubmissionOutcome::Unknown as i32,
            ..Default::default() };
        assert_eq!(project_job_outcomes(&job).unwrap(), (Some("unknown"), None));
        job.stop_outcome = ScenarioJobStopOutcome::Confirmed as i32;
        assert!(project_job_outcomes(&job).is_err());
        job.status = ScenarioJobStatus::Canceled as i32;
        assert!(project_job_outcomes(&job).is_err());
        job.stop_outcome = ScenarioJobStopOutcome::Unconfirmed as i32;
        assert_eq!(project_job_outcomes(&job).unwrap(), (Some("unknown"), Some("unconfirmed")));
        job.submission_outcome = 777;
        assert!(project_job_outcomes(&job).is_err());
        job.submission_outcome = 0;
        job.stop_outcome = 0;
        assert_eq!(project_job_outcomes(&job).unwrap(), (None, None));
        let interruption = project_execution_interruption(Some(ExecutionInterruption {
            cause: ExecutionInterruptionCause::RuntimeRestart as i32,
            resubmit_disposition: ExecutionResubmitDisposition::OutcomeUncertain as i32,
        })).unwrap();
        assert_eq!(interruption["resubmitDisposition"], "outcome-uncertain");
    }

    #[test]
    fn canonical_audio_source_is_a_closed_owned_reference() {
        let parsed: crate::LocalAppArtifactUploadSource = serde_json::from_value(json!({
            "kind": "app-asset", "relativePath": "sources/原曲.mp3"
        })).unwrap();
        assert!(matches!(parsed, crate::LocalAppArtifactUploadSource::AppAsset { relative_path } if relative_path == "sources/原曲.mp3"));
        for value in [
            json!({"kind": "host-path", "path": "C:/private.wav"}),
            json!({"kind": "artifact", "artifactId": "a", "accountId": "another-owner"}),
            json!({"kind": "app-asset", "relativePath": "a.wav", "modelId": "override"}),
        ] {
            assert!(serde_json::from_value::<crate::LocalAppArtifactUploadSource>(value).is_err());
        }
        assert!(serde_json::from_value::<crate::LocalAppCanonicalAudioPreparation>(json!({
            "profile": "canonical-pcm-v1", "targetSampleRateHz": 48000, "decoderPath": "private"
        })).is_err());
    }

    #[tokio::test]
    async fn invalid_audio_preparation_is_rejected_before_transport() {
        let channel = Channel::from_static("http://127.0.0.1:9").connect_lazy();
        for (bytes, preparation) in [
            (vec![1], Some(crate::LocalAppCanonicalAudioPreparation { profile: "canonical-pcm-v1".into(), target_sample_rate_hz: None, channel_mode: None })),
            (vec![], None),
            (vec![], Some(crate::LocalAppCanonicalAudioPreparation { profile: "other".into(), target_sample_rate_hz: None, channel_mode: None })),
        ] {
            let error = upload_artifact(channel.clone(), LocalAppScenarioUploadArtifactRequest {
                bytes, mime_type: "audio/wav".into(),
                source: Some(crate::LocalAppArtifactUploadSource::Artifact { artifact_id: "source-1".into() }),
                audio_preparation: preparation,
            }).await.unwrap_err();
            assert_eq!(error.reason_code(), invalid_payload().reason_code());
        }
    }

    #[test]
    fn in_band_stream_failure_preserves_the_original_turn_and_uncertainty() {
        let failed = project_text_turn_event(
            crate::generated::StreamLocalAppTextTurnEvent {
                sequence: 2,
                trace_id: "trace-broken".into(),
                payload: Some(TextTurnPayload::Failed(LocalAppTextTurnFailed {
                    reason_code: crate::generated::ReasonCode::AiStreamBroken as i32,
                    action_hint: "confirm_outcome_and_charges_before_new_request".into(),
                    interruption: Some(ExecutionInterruption {
                        cause: ExecutionInterruptionCause::Unspecified as i32,
                        resubmit_disposition: ExecutionResubmitDisposition::OutcomeUncertain as i32,
                    }),
                    diagnostic: None,
                })),
            },
            2,
            &mut 7,
        ).unwrap();
        assert_eq!(failed["type"], "failed");
        assert_eq!(failed["reasonCode"], "ai-stream-broken");
        assert_eq!(failed["traceId"], "trace-broken");
        assert_eq!(failed["interruption"]["resubmitDisposition"], "outcome-uncertain");
    }

    #[test]
    fn text_stream_continuity_boundary_preserves_bytes_and_content_budget() {
        use crate::generated::{LocalAppTextTurnContinuity, ReasoningContinuityCarrier, StreamLocalAppTextTurnEvent};
        for size in [78_269, 131_072, 131_073] {
            let carrier = ReasoningContinuityCarrier {
                kind: "gemini.generate_content.thought".into(),
                version: 1,
                payload: vec![255; size],
            };
            let event = StreamLocalAppTextTurnEvent {
                sequence: 1,
                trace_id: "bounded-test".into(),
                payload: Some(TextTurnPayload::ReasoningContinuity(LocalAppTextTurnContinuity {
                    item_index: 0,
                    carrier: Some(carrier.clone()),
                })),
            };
            let mut total = 0;
            let result = project_text_turn_event(event.clone(), 1, &mut total);
            if size > 131_072 {
                assert!(result.is_err());
                assert_eq!(total, 0);
                continue;
            }
            let projected = result.unwrap();
            assert_eq!(projected["carrier"]["payload"], json!(carrier.payload));
            assert_eq!(total, prost::Message::encoded_len(&carrier));
            assert!(serde_json::to_vec(&projected).unwrap().len() > 256 * 1024);
            let mut counter = 256 * 1024 - total;
            project_text_turn_event(event.clone(), 1, &mut counter).unwrap();
            assert_eq!(counter, 256 * 1024);
            counter -= total - 1;
            assert!(project_text_turn_event(event, 1, &mut counter).is_err());
        }
    }

    #[test]
    fn text_stream_budget_counts_content_before_json_expansion() {
        use crate::generated::{LocalAppTextTurnContinuity, LocalAppTextTurnDelta, LocalAppTextTurnToolCall, ReasoningContinuityCarrier, StreamLocalAppTextTurnEvent, ToolCall};
        let carrier = ReasoningContinuityCarrier {
            kind: "openai_codex.responses.encrypted-reasoning".into(), version: 1,
            payload: serde_json::to_vec(&json!({
                "type": "reasoning", "id": "rs_budget", "encrypted_content": "A".repeat(60 * 1024), "summary": []
            })).unwrap(),
        };
        let call = ToolCall {
            id: "call-budget".into(), name: "search".into(),
            arguments_json: format!("{{\"values\":[{}]}}", vec!["1e20"; 16 * 1024].join(",")),
            ..Default::default()
        };
        let mut total_bytes = 0;
        let mut sequence = 0;
        let mut send = |payload| {
            sequence += 1;
            project_text_turn_event(StreamLocalAppTextTurnEvent {
                sequence, trace_id: "trace-budget".into(), payload: Some(payload),
            }, sequence, &mut total_bytes)
        };
        send(TextTurnPayload::ReasoningContinuity(LocalAppTextTurnContinuity { item_index: 0, carrier: Some(carrier.clone()) })).unwrap();
        send(TextTurnPayload::ToolCall(LocalAppTextTurnToolCall { item_index: 1, tool_call: Some(call.clone()) })).unwrap();
        let remaining = 256 * 1024 - prost::Message::encoded_len(&carrier) - prost::Message::encoded_len(&call);
        let mut sent = 0;
        while sent < remaining {
            let bytes = (remaining - sent).min(50 * 1024);
            send(TextTurnPayload::Delta(LocalAppTextTurnDelta { item_index: 2, text: "x".repeat(bytes) })).unwrap();
            sent += bytes;
        }
        assert!(send(TextTurnPayload::Delta(LocalAppTextTurnDelta { item_index: 2, text: "x".into() })).is_err());
    }

    #[test]
    fn video_inputs_and_automatic_duration_are_bounded() {
        let mut input = json!({
            "type": "video-generate",
            "mode": "i2v-reference",
            "prompt": "",
            "negativePrompt": "",
            "inputs": (0..64)
                .map(|i| json!({"role": "reference", "ref": {"artifactId": format!("owned-{i}")}, "mediaKind": "image"}))
                .collect::<Vec<_>>(),
            "options": {"resolution": "480p", "ratio": "adaptive", "durationSeconds": -1, "watermark": false, "generateAudio": false}
        });
        let JobSpec::VideoGenerate(spec) = parse_job_spec(input.clone()).unwrap() else {
            panic!("video spec")
        };
        assert_eq!(spec.inputs.len(), 64);
        assert_eq!(spec.options.as_ref().unwrap().duration_seconds, Some(-1));
        assert_eq!(spec.options.as_ref().unwrap().generate_audio, Some(false));
        assert_eq!(spec.options.as_ref().unwrap().service_tier, "");
        assert_eq!(spec.options.as_ref().unwrap().execution_expires_after_seconds, 0);
        input["inputs"]
            .as_array_mut()
            .unwrap()
            .push(json!({"role": "reference", "ref": {"artifactId": "too-many"}, "mediaKind": "image"}));
        assert!(parse_job_spec(input.clone()).is_err());
        input["inputs"].as_array_mut().unwrap().pop();
        input["options"]["durationSeconds"] = json!(-2);
        assert!(parse_job_spec(input.clone()).is_err());
        input["options"]["durationSeconds"] = json!(-1);
        input["options"]["serviceTier"] = json!("flex");
        assert!(parse_job_spec(input).is_err());
    }

    #[test]
    fn t2v_reference_audio_uses_canonical_media_input_item() {
        let JobSpec::VideoGenerate(spec) = parse_job_spec(json!({
            "type": "video-generate", "mode": "t2v", "prompt": "A harbor.", "negativePrompt": "",
            "inputs": [{
                "role": "reference",
                "ref": { "httpsUrl": "https://media.example.test/reference.mp3" },
                "mediaKind": "audio"
            }],
            "options": { "resolution": "720p", "ratio": "16:9", "durationSeconds": 4 }
        })).expect("T2V reference audio") else {
            panic!("expected video Job spec");
        };
        assert_eq!(spec.mode, VideoMode::T2v as i32);
        assert_eq!(spec.inputs.len(), 1);
        assert_eq!(spec.inputs[0].role, MediaInputRole::Reference as i32);
        assert_eq!(spec.inputs[0].media_kind, MediaKind::Audio as i32);
        assert_eq!(
            spec.inputs[0].r#ref.as_ref().and_then(|r| r.source.as_ref()),
            Some(&MediaInputRefSource::HttpsUrl(
                "https://media.example.test/reference.mp3".to_string()
            ))
        );
    }

    #[test]
    fn local_upload_audio_mime_set_is_closed() {
        for mime in ["audio/wav", "audio/mpeg", "audio/flac", "audio/ogg", "audio/mp4",
                     "audio/aac", "audio/webm", "audio/midi"] {
            assert!(valid_upload_mime(mime), "{mime}");
        }
        assert!(!valid_upload_mime("audio/unknown"));
        assert!(!valid_upload_mime("application/octet-stream"));
    }

    #[test]
    fn face_replacement_job_has_two_owned_references_and_no_sync_alias() {
        let input = json!({
            "type": "image-face-swap",
            "referenceImageArtifactId": "reference-1",
            "targetImageArtifactId": "target-1"
        });
        match parse_job_spec(input.clone()).unwrap() {
            JobSpec::ImageFaceSwap(spec) => {
                assert_eq!(spec.reference_image_artifact_id, "reference-1");
                assert_eq!(spec.target_image_artifact_id, "target-1");
            }
            _ => panic!("wrong face replacement wire spec"),
        }
        assert!(parse_execute_spec(input.clone()).is_err());
        let mut expanded = input.clone();
        expanded["provider"] = json!("local");
        assert!(parse_job_spec(expanded).is_err());
        let mut missing = input;
        missing["targetImageArtifactId"] = json!("");
        assert!(parse_job_spec(missing).is_err());
    }

    #[test]
    fn face_tracking_job_accepts_one_owned_video() {
        let source = json!({"role":"source","mediaKind":"video","ref":{"artifactId":"performance","displayName":"clip.mp4"}});
        let request = json!({"type":"vision-face-track","inputs":[source]});
        assert!(parse_execute_spec(request.clone()).is_err());
        let JobSpec::VisionFaceTrack(spec) = parse_job_spec(request.clone()).unwrap()
            else { panic!("expected a face tracking Job") };
        let video = spec.inputs[0].r#ref.as_ref().unwrap();
        assert_eq!(video.display_name, "clip.mp4");
        assert!(matches!(&video.source, Some(MediaInputRefSource::ArtifactId(id)) if id == "performance"));
        for (key, value) in [
            ("mediaKind", json!("image")),
            ("role", json!("performance")),
            ("ref", json!({"httpsUrl":"https://example.org/clip.mp4"})),
            ("attributes", json!({})),
        ] {
            let mut bad = request.clone();
            bad["inputs"][0][key] = value;
            assert!(parse_job_spec(bad).is_err());
        }
        let mut bad = request;
        bad["inputs"] = json!([source, source]);
        assert!(parse_job_spec(bad).is_err());
    }

    #[test]
    fn face_tracking_job_projects_summary_only_with_one_completed_motion() {
        use crate::generated::FaceTrackSummary;
        let motion = LocalAppScenarioArtifact {
            artifact_id: "motion".into(),
            artifact_role: crate::generated::ArtifactRole::Primary as i32,
            mime_type: "application/json".into(),
            size_bytes: 17 * 1024 * 1024,
            sha256: "a".repeat(64),
            ..Default::default()
        };
        let summary = FaceTrackSummary { frame_count: 500, tracked_count: 260, duration_ms: 10_223 };
        let mut job = LocalAppScenarioJob {
            job_id: "tracking-job".into(),
            scenario_type: ScenarioType::VisionFaceTrack as i32,
            status: ScenarioJobStatus::Completed as i32,
            artifacts: vec![motion.clone()],
            face_track_summary: Some(summary),
            ..Default::default()
        };
        let projected = project_job(job.clone()).unwrap();
        assert_eq!(projected["scenarioType"], "vision-face-track");
        assert_eq!(projected["faceTrackSummary"], json!({"frameCount":500,"trackedCount":260,"durationMs":10223}));
        for invalid in [
            None,
            Some(FaceTrackSummary { tracked_count: 0, ..summary }),
            Some(FaceTrackSummary { tracked_count: 501, ..summary }),
            Some(FaceTrackSummary { duration_ms: 0, ..summary }),
        ] {
            job.face_track_summary = invalid;
            assert!(project_job(job.clone()).is_err());
        }
        job.face_track_summary = Some(summary);
        for invalid in [
            vec![],
            vec![motion.clone(), motion.clone()],
            vec![LocalAppScenarioArtifact { mime_type: "model/gltf-binary".into(), ..motion.clone() }],
            vec![LocalAppScenarioArtifact { size_bytes: 0, ..motion.clone() }],
            vec![LocalAppScenarioArtifact { sha256: "".into(), ..motion.clone() }],
            vec![LocalAppScenarioArtifact { artifact_role: 0, ..motion.clone() }],
        ] {
            job.artifacts = invalid;
            assert!(project_job(job.clone()).is_err());
        }
        job.status = ScenarioJobStatus::Running as i32;
        job.artifacts.clear();
        assert!(project_job(job.clone()).is_err());
        job.face_track_summary = None;
        assert!(project_job(job.clone()).is_ok());
        job.artifacts.push(motion);
        assert!(project_job(job).is_err());
    }

    #[test]
    fn head_reconstruction_job_accepts_one_owned_image() {
        let source = json!({"role":"source","mediaKind":"image","ref":{"artifactId":"portrait","displayName":"Peach.jpg"}});
        let request = json!({"type":"vision-head-reconstruct","inputs":[source]});
        assert!(parse_execute_spec(request.clone()).is_err());
        let JobSpec::VisionHeadReconstruct(spec) = parse_job_spec(request.clone()).unwrap()
            else { panic!("unexpected head reconstruction wire variant") };
        let photo = spec.inputs[0].r#ref.as_ref().unwrap();
        assert_eq!(photo.display_name, "Peach.jpg");
        assert!(matches!(&photo.source, Some(MediaInputRefSource::ArtifactId(id)) if id == "portrait"));
        for (key, value) in [
            ("mediaKind", json!("video")),
            ("role", json!("reference")),
            ("ref", json!({"httpsUrl":"https://example.com/portrait.jpg"})),
            ("attributes", json!({})),
            ("attributes", JsonValue::Null),
        ] {
            let mut bad = request.clone();
            bad["inputs"][0][key] = value;
            assert!(parse_job_spec(bad).is_err());
        }
        for items in [json!([]), json!([source,source])] {
            let mut bad = request.clone();
            bad["inputs"] = items;
            assert!(parse_job_spec(bad).is_err());
        }
    }

    #[test]
    fn head_reconstruction_job_requires_one_completed_glb() {
        let glb = LocalAppScenarioArtifact {
            artifact_id: "head".into(),
            artifact_role: crate::generated::ArtifactRole::Primary as i32,
            mime_type: "model/gltf-binary".into(),
            size_bytes: 65 * 1024 * 1024,
            sha256: "f".repeat(64),
            ..Default::default()
        };
        let mut job = LocalAppScenarioJob {
            job_id: "head-job".into(),
            scenario_type: ScenarioType::VisionHeadReconstruct as i32,
            status: ScenarioJobStatus::Completed as i32,
            artifacts: vec![glb.clone()],
            ..Default::default()
        };
        let projected = project_job(job.clone()).unwrap();
        assert_eq!(projected["scenarioType"], "vision-head-reconstruct");
        assert_eq!(projected["artifacts"][0]["artifactRole"], "primary");
        for invalid in [
            vec![],
            vec![glb.clone(), glb.clone()],
            vec![LocalAppScenarioArtifact { artifact_role: 0, ..glb.clone() }],
            vec![LocalAppScenarioArtifact { mime_type: "image/png".into(), ..glb.clone() }],
            vec![LocalAppScenarioArtifact { sha256: "x".repeat(64), ..glb.clone() }],
            vec![LocalAppScenarioArtifact { size_bytes: 0, ..glb.clone() }],
        ] {
            job.artifacts = invalid;
            assert!(project_job(job.clone()).is_err());
        }
        job.status = ScenarioJobStatus::Canceled as i32;
        job.artifacts = vec![glb];
        assert!(project_job(job.clone()).is_err());
        job.artifacts.clear();
        assert!(project_job(job).is_ok());
    }

    #[test]
    fn super_resolution_jobs_keep_the_owned_source_and_reject_authority_fields() {
        for kind in ["image-upscale", "video-upscale"] {
            let media_kind = if kind == "image-upscale" { "image" } else { "video" };
            let input = json!({"type":kind,"inputs":[{"role":"source","mediaKind":media_kind,"ref":{"artifactId":"owned-source"}}],"scale":2,"seed":0});
            let parsed = parse_job_spec(input.clone()).expect("admitted super-resolution input");
            let spec = match parsed {
                JobSpec::ImageUpscale(spec) if kind == "image-upscale" => spec,
                JobSpec::VideoUpscale(spec) if kind == "video-upscale" => spec,
                _ => panic!("unexpected scenario variant"),
            };
            assert!(matches!(spec.inputs[0].r#ref.as_ref().and_then(|r| r.source.as_ref()), Some(crate::generated::media_input_ref::Source::ArtifactId(id)) if id == "owned-source"));
            assert_eq!(spec.scale, 2);
            assert_eq!(spec.seed, Some(0));
            let mut omitted_seed = input.clone();
            omitted_seed.as_object_mut().unwrap().remove("seed");
            let parsed = parse_job_spec(omitted_seed).expect("seed is optional");
            let spec = match parsed {
                JobSpec::ImageUpscale(spec) | JobSpec::VideoUpscale(spec) => spec,
                _ => panic!("unexpected scenario variant"),
            };
            assert_eq!(spec.seed, None);
            for (key, value) in [("scale", json!(3)), ("seed", json!(-1)), ("sourceArtifactId", json!("")), ("modelPath", json!("/unowned/model"))] {
                let mut invalid = input.clone();
                invalid[key] = value;
                assert!(parse_job_spec(invalid).is_err());
            }
        }
    }

    #[test]
    fn the_caller_deadline_travels_with_the_call_in_milliseconds() {
        use std::time::Duration;
        assert_eq!(execute_deadline_millis(Duration::from_millis(100)), 100);
        let text = parse_execute_spec(json!({"type":"text-generate","messages":[{"role":"user","text":"hi"}]})).unwrap();
        assert_eq!(execute_deadline_millis(execute_deadline(None, &text).unwrap()), 120_000);
    }

    #[test]
    fn text_turn_deadline_is_top_level_optional_and_depends_on_this_turns_tools() {
        let mut input = json!({"messages":[{"role":"user","text":"hi"}]});
        let parse = |data: &JsonValue| text_behavior::request(serde_json::from_value(data.clone()).unwrap());
        assert_eq!(parse(&input).unwrap().timeout_ms, 0);
        input["timeoutMs"] = json!(120_000);
        assert_eq!(parse(&input).unwrap().timeout_ms, 120_000);
        input["timeoutMs"] = json!(120_001);
        assert!(parse(&input).is_err());
        input["tools"] = json!([]);
        assert!(parse(&input).is_err());
        input["tools"] = json!([{"name":"read","inputSchema":{"type":"object"}}]);
        input["timeoutMs"] = json!(300_000);
        let turn = parse(&input).unwrap();
        assert_eq!(turn.timeout_ms, 300_000);
        assert_eq!(turn.spec.unwrap().tools.len(), 1);
        for ms in [0, -1, 300_001] {
            input["timeoutMs"] = json!(ms);
            assert!(parse(&input).is_err());
        }
    }

    #[tokio::test]
    async fn text_turn_deadline_covers_open_and_does_not_restart_after_progress() {
        for progressed in [false, true] {
            let (tx, mut rx) = mpsc::channel(2);
            let at = tokio::time::Instant::now();
            let forward = async {
                if progressed {
                    tx.send(Ok(json!({"type":"delta"}))).await.unwrap();
                }
                std::future::pending().await
            };
            finish_text_turn(&tx, Some(at), forward).await;
            if progressed {
                assert_eq!(rx.recv().await.unwrap().unwrap()["type"], "delta");
            }
            assert_eq!(rx.recv().await.unwrap().unwrap_err().reason_code(), LocalAppReasonCode::Timeout);
            assert!(rx.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn a_read_terminal_survives_backpressure_and_close_stops_an_unbounded_turn() {
        for kind in ["failed", "completed"] {
            let (tx, mut rx) = mpsc::channel(1);
            tx.send(Ok(json!({"type":"delta"}))).await.unwrap();
            let at = tokio::time::Instant::now();
            let terminal = async { Ok(Some(json!({"type":kind}))) };
            let (_, first) = tokio::join!(biased; finish_text_turn(&tx, Some(at), terminal), rx.recv());
            assert_eq!(first.unwrap().unwrap()["type"], "delta");
            assert_eq!(rx.recv().await.unwrap().unwrap()["type"], kind);
        }
        let (tx, rx) = mpsc::channel(1);
        drop(rx);
        finish_text_turn(&tx, None, async { panic!("closed before submission") }).await;
    }

    #[test]
    fn a_runtime_reset_within_a_clock_tick_of_the_deadline_is_that_deadline() {
        use std::time::Duration;
        assert!(execute_deadline_elapsed(Duration::from_millis(95), Duration::from_millis(100)));
        assert!(execute_deadline_elapsed(Duration::from_millis(100), Duration::from_millis(100)));
        assert!(!execute_deadline_elapsed(Duration::from_millis(50), Duration::from_millis(100)));
    }

    #[test]
    fn only_admitted_functions_extend_an_explicit_execute_deadline() {
        use std::time::Duration;
        let mut input = json!({"type":"text-generate","messages":[{"role":"user","text":"hi"}]});
        let plain = parse_execute_spec(input.clone()).unwrap();
        input["tools"] = json!([{"name":"search","inputSchema":{"type":"object"}}]);
        let tools = parse_execute_spec(input.clone()).unwrap();
        let call = |ms, spec: &ExecuteSpec| execute_deadline(Some(Duration::from_millis(ms)), spec);
        assert_eq!(execute_deadline(None, &tools).unwrap(), Duration::from_secs(UNARY_TIMEOUT_SECONDS));
        for spec in [&plain, &tools] {
            assert_eq!(call(1, spec).unwrap(), Duration::from_millis(1));
            assert_eq!(call(120_000, spec).unwrap(), Duration::from_secs(120));
            assert!(call(0, spec).is_err());
            assert!(call(300_001, spec).is_err());
        }
        assert!(call(120_001, &plain).is_err());
        assert_eq!(call(300_000, &tools).unwrap(), Duration::from_secs(300));
        input["timeoutMs"] = json!(100);
        assert!(parse_execute_spec(input).is_err());
        // text-decide is a synchronous Scenario and never an async Job spec.
        assert!(parse_job_spec(json!({
            "type": "text-decide",
            "state": { "text": "state" },
            "questions": [{ "id": "q", "instructions": { "text": "?" }, "kind": "boolean" }],
        }))
        .is_err());
    }

    #[test]
    fn execute_spec_rejects_unknown_fields_and_unbounded_embed_inputs() {
        assert!(parse_execute_spec(json!({"type": "text-embed", "inputs": ["hello"]})).is_ok());
        assert!(parse_execute_spec(
            json!({"type": "text-embed", "inputs": ["hello"], "modelId": "forbidden"})
        )
        .is_err());
        assert!(parse_execute_spec(json!({"type": "text-embed", "inputs": []})).is_err());
    }

    #[test]
    fn embedding_dimensions_keep_optional_presence_and_positive_integer_bounds() {
        match parse_execute_spec(json!({"type": "text-embed", "inputs": ["hello"]})).unwrap() {
            ExecuteSpec::TextEmbed(value) => assert_eq!(value.dimensions, None),
            _ => panic!("expected embedding spec"),
        }
        for width in [1_u64, 1024, u32::MAX as u64] {
            match parse_execute_spec(json!({"type": "text-embed", "inputs": ["hello"], "dimensions": width})).unwrap() {
                ExecuteSpec::TextEmbed(value) => assert_eq!(value.dimensions, Some(width as u32)),
                _ => panic!("expected embedding spec"),
            }
        }
        for invalid in [json!(0), json!(-1), json!(1.5), json!("256"), json!(null), json!(4_294_967_296_u64)] {
            assert!(parse_execute_spec(json!({"type": "text-embed", "inputs": ["hello"], "dimensions": invalid})).is_err());
        }
    }

    #[test]
    fn embedding_retrieval_purpose_is_typed_without_altering_text() {
        for (purpose, expected) in [("retrieval-document", crate::generated::TextEmbedPurpose::RetrievalDocument), ("retrieval-query", crate::generated::TextEmbedPurpose::RetrievalQuery)] {
            match parse_execute_spec(json!({"type":"text-embed","inputs":["original text"],"purpose":purpose})).unwrap() {
                ExecuteSpec::TextEmbed(value) => { assert_eq!(value.purpose, expected as i32); assert_eq!(value.inputs, vec!["original text"]); },
                _ => panic!("expected embedding spec"),
            }
        }
        for purpose in [json!("clustering"), json!(null), json!(1)] {
            assert!(parse_execute_spec(json!({"type":"text-embed","inputs":["text"],"purpose":purpose})).is_err());
        }
    }

    #[test]
    fn embedding_usage_preserves_missing_and_reported_zero_without_estimates() {
        use crate::generated::{EmbeddingVector, UsageStats};
        let output = |usage| LocalAppTextEmbedOutput {
            vectors: vec![EmbeddingVector { values: vec![0.25, 0.75] }],
            space_id: "space-short".into(), usage,
        };
        assert!(project_embedding_output(output(None)).unwrap().get("usage").is_none());
        let zero = project_embedding_output(output(Some(UsageStats::default()))).unwrap();
        assert_eq!(zero["usage"], json!({"promptTokens": 0, "completionTokens": 0, "totalTokens": 0}));
        let reported = project_embedding_output(output(Some(UsageStats { input_tokens: 7, output_tokens: 2, ..Default::default() }))).unwrap();
        assert_eq!(reported["usage"]["totalTokens"], json!(9));
        for usage in [UsageStats { input_tokens: -1, ..Default::default() }, UsageStats { input_tokens: i64::MAX, output_tokens: 1, ..Default::default() }] {
            assert!(project_embedding_output(output(Some(usage))).is_err());
        }
    }

    #[test]
    fn text_completion_preserves_reported_usage_without_estimating_missing_counts() {
        use crate::generated::{LocalAppTextTurnCompleted, StreamLocalAppTextTurnEvent, UsageStats};
        for usage in [None, Some(UsageStats::default()), Some(UsageStats { input_tokens: 7, output_tokens: 2, ..Default::default() })] {
            let projected = project_text_turn_event(StreamLocalAppTextTurnEvent {
                sequence: 1, trace_id: "text-usage".into(),
                payload: Some(TextTurnPayload::Completed(LocalAppTextTurnCompleted { configuration:None, finish_reason: 1, usage: usage.clone() })),
            }, 1, &mut 0).unwrap();
            match usage {
                None => assert!(projected.get("usage").is_none()),
                Some(usage) => assert_eq!(projected["usage"], json!({"promptTokens": usage.input_tokens, "completionTokens": usage.output_tokens, "totalTokens": usage.input_tokens + usage.output_tokens})),
            }
        }
    }

    #[test]
    fn job_spec_rejects_route_selection_and_oversized_inline_audio() {
        let image = json!({
            "type": "image-generate",
            "prompt": "portrait",
            "negativePrompt": "",
            "n": 1,
            "size": "1024x1024",
            "aspectRatio": "1:1",
            "quality": "",
            "style": "",
            "seed": 0,
            "inputs": [
                {
                    "role": "reference",
                    "ref": { "httpsUrl": "https://example.com/reference.png" },
                    "mediaKind": "image"
                },
                {
                    "role": "mask",
                    "ref": { "httpsUrl": "https://example.com/mask.png" },
                    "mediaKind": "image"
                }
            ]
        });
        assert!(parse_job_spec(image.clone()).is_ok());
        let artifact_image = json!({
            "type": "image-generate",
            "prompt": "edit portrait",
            "size": "1024x1024",
            "inputs": [
                { "role": "source", "ref": { "artifactId": "artifact-image-source-1" } }
            ]
        });
        assert!(parse_job_spec(artifact_image).is_ok());
        let inpaint_contract = json!({
            "type": "image-generate",
            "prompt": "inpaint portrait",
            "size": "1024x1024",
            "strength": 0.6,
            "inputs": [
                { "role": "source", "ref": { "artifactId": "artifact-image-source-1" } },
                { "role": "mask", "ref": { "artifactId": "artifact-image-mask-1" } }
            ]
        });
        assert!(parse_job_spec(inpaint_contract).is_ok());
        let mut injected = image.as_object().unwrap().clone();
        injected.insert("provider".to_string(), json!("private"));
        assert!(parse_job_spec(JsonValue::Object(injected)).is_err());
        assert!(base64_bytes_input(&json!(base64_bytes_output(&[0u8; 32])), 16).is_err());
        assert!(base64_bytes_input(&json!(vec![0u8; 8]), 16).is_err());
    }

    #[test]
    fn image_generate_accepts_three_ordered_references_plus_mask_and_aligned_n_bounds() {
        let spec = json!({
            "type": "image-generate",
            "prompt": "compose character pose in studio",
            "n": 16,
            "strength": 0.75,
            "inputs": [
                {
                    "role": "reference",
                    "ref": { "artifactId": "ref-pose-1", "displayName": "pose.png" },
                    "mediaKind": "image"
                },
                {
                    "role": "reference",
                    "ref": { "artifactId": "ref-character-2" }
                },
                {
                    "role": "reference",
                    "ref": { "httpsUrl": "https://cdn.example.test/style-3.png", "displayName": "style.png" },
                    "mediaKind": "image"
                },
                {
                    "role": "mask",
                    "ref": { "artifactId": "mask-alpha-4" },
                    "mediaKind": "image"
                }
            ]
        });
        let JobSpec::ImageGenerate(wire) = parse_job_spec(spec.clone()).expect("canonical image spec") else {
            panic!("expected image job");
        };
        assert_eq!(wire.n, Some(16));
        assert_eq!(wire.strength, Some(0.75));
        assert_eq!(wire.inputs.len(), 4);
        assert_eq!(wire.inputs[0].role, MediaInputRole::Reference as i32);
        assert_eq!(wire.inputs[0].media_kind, MediaKind::Image as i32);
        assert_eq!(
            wire.inputs[0].r#ref.as_ref().unwrap().source,
            Some(MediaInputRefSource::ArtifactId("ref-pose-1".into()))
        );
        assert_eq!(wire.inputs[0].r#ref.as_ref().unwrap().display_name, "pose.png");
        assert_eq!(wire.inputs[1].role, MediaInputRole::Reference as i32);
        assert_eq!(wire.inputs[1].media_kind, MediaKind::Unspecified as i32);
        assert_eq!(
            wire.inputs[1].r#ref.as_ref().unwrap().source,
            Some(MediaInputRefSource::ArtifactId("ref-character-2".into()))
        );
        assert_eq!(wire.inputs[2].role, MediaInputRole::Reference as i32);
        assert_eq!(
            wire.inputs[2].r#ref.as_ref().unwrap().source,
            Some(MediaInputRefSource::HttpsUrl("https://cdn.example.test/style-3.png".into()))
        );
        assert_eq!(wire.inputs[3].role, MediaInputRole::Mask as i32);
        assert_eq!(
            wire.inputs[3].r#ref.as_ref().unwrap().source,
            Some(MediaInputRefSource::ArtifactId("mask-alpha-4".into()))
        );

        // Old 2..=14 reference clamp is gone: 1 or 20 references are accepted; >64 rejected.
        let single_ref = json!({
            "type": "image-generate",
            "prompt": "single ref",
            "inputs": [{ "role": "reference", "ref": { "artifactId": "ref-only" } }]
        });
        assert!(parse_job_spec(single_ref).is_ok());
        let twenty_refs = json!({
            "type": "image-generate",
            "prompt": "twenty refs",
            "inputs": (0..20)
                .map(|i| json!({ "role": "reference", "ref": { "artifactId": format!("ref-{i}") } }))
                .collect::<Vec<_>>()
        });
        assert!(parse_job_spec(twenty_refs).is_ok());
        let sixty_five_refs = json!({
            "type": "image-generate",
            "prompt": "too many refs",
            "inputs": (0..65)
                .map(|i| json!({ "role": "reference", "ref": { "artifactId": format!("ref-{i}") } }))
                .collect::<Vec<_>>()
        });
        assert!(parse_job_spec(sixty_five_refs).is_err());

        // n > 16 fails closed; httpsUrl without mediaKind fails closed; strength without source/reference fails closed.
        let mut too_many_n = spec.clone();
        too_many_n["n"] = json!(17);
        assert!(parse_job_spec(too_many_n).is_err());

        let missing_media_kind = json!({
            "type": "image-generate",
            "prompt": "missing kind",
            "inputs": [{ "role": "reference", "ref": { "httpsUrl": "https://cdn.example.test/a.png" } }]
        });
        assert!(parse_job_spec(missing_media_kind).is_err());

        let orphan_strength = json!({
            "type": "image-generate",
            "prompt": "orphan strength",
            "strength": 0.5,
            "inputs": [{ "role": "mask", "ref": { "artifactId": "mask-1" } }]
        });
        assert!(parse_job_spec(orphan_strength).is_err());

        // Retired legacy fields are strictly rejected.
        for (legacy_key, legacy_val) in [
            ("referenceImages", json!(["https://example.com/a.png"])),
            ("referenceImageArtifactId", json!("ref-1")),
            ("referenceImageArtifactIds", json!(["ref-1", "ref-2"])),
            ("mask", json!("https://example.com/m.png")),
            ("maskArtifactId", json!("mask-1")),
            ("markup", json!("https://example.com/u.png")),
            ("markupArtifactId", json!("markup-1")),
            ("controlImage", json!({"imageArtifactId": "ctrl-1", "type": 4})),
            ("responseFormat", json!("b64_json")),
            ("renderOptions", json!({"prompt_extend": "true"})),
        ] {
            let mut legacy = json!({ "type": "image-generate", "prompt": "legacy" });
            legacy[legacy_key] = legacy_val;
            assert!(
                parse_job_spec(legacy).is_err(),
                "retired field {legacy_key} must be rejected"
            );
        }
    }

    #[test]
    fn image_render_controls_and_control_input_attributes_are_strictly_validated() {
        let input = json!({
            "type": "image-generate",
            "prompt": "edit",
            "quality": "low",
            "complexity": "high",
            "outputFormat": "webp",
            "background": "transparent",
            "inputs": [
                { "role": "source", "ref": { "artifactId": "source" } },
                { "role": "markup", "ref": { "artifactId": "overlay" } },
                {
                    "role": "control",
                    "ref": { "artifactId": "owned-map" },
                    "attributes": { "controlType": "canny", "strength": 0.75 }
                }
            ]
        });
        let JobSpec::ImageGenerate(parsed) = parse_job_spec(input.clone()).unwrap() else {
            panic!("expected image");
        };
        assert_eq!(parsed.complexity, "high");
        assert_eq!(parsed.output_format, "webp");
        assert_eq!(parsed.background, "transparent");
        let mut bad_background = input;
        bad_background["background"] = json!("white");
        assert!(parse_job_spec(bad_background).is_err());
        assert_eq!(parsed.frame_count, None);
        assert_eq!(parsed.inputs[1].role, MediaInputRole::Markup as i32);
        assert_eq!(parsed.inputs[2].role, MediaInputRole::Control as i32);
        let control_attrs = parsed.inputs[2].attributes.as_ref().unwrap();
        assert_eq!(control_attrs.control_type, ImageControlType::Canny as i32);
        assert_eq!(control_attrs.strength, Some(0.75));

        // Control without controlType fails closed; control with unknown attribute fails closed.
        let missing_ctrl_type = json!({
            "type": "image-generate",
            "prompt": "yellow cup",
            "inputs": [{ "role": "control", "ref": { "artifactId": "owned-map" } }]
        });
        assert!(parse_job_spec(missing_ctrl_type).is_err());

        let unknown_attr = json!({
            "type": "image-generate",
            "prompt": "yellow cup",
            "inputs": [{
                "role": "control",
                "ref": { "artifactId": "owned-map" },
                "attributes": { "controlType": "tile", "path": "C:/private.png" }
            }]
        });
        assert!(parse_job_spec(unknown_attr).is_err());

        let gif = json!({
            "type": "image-generate",
            "prompt": "animate",
            "outputFormat": "gif",
            "frameCount": 16,
            "frameDurationMs": 36
        });
        let JobSpec::ImageGenerate(parsed_gif) = parse_job_spec(gif.clone()).unwrap() else {
            panic!("expected animation");
        };
        assert_eq!(parsed_gif.frame_count, Some(16));
        assert_eq!(parsed_gif.frame_duration_ms, Some(36));
        let mut bad_gif = gif;
        bad_gif["frameCount"] = json!(17);
        assert!(parse_job_spec(bad_gif).is_err());
    }

    #[test]
    fn optional_scalar_presence_and_owner_clamps_are_preserved() {
        let image = parse_job_spec(json!({
            "type": "image-generate", "prompt": "portrait", "negativePrompt": "",
            "n": 0, "size": "", "aspectRatio": "", "quality": "", "style": "", "seed": 0
        }))
        .expect("explicit zero image options");
        let JobSpec::ImageGenerate(image) = image else {
            panic!("image spec");
        };
        assert_eq!(image.n, Some(0));
        assert_eq!(image.seed, Some(0));

        let omitted = parse_job_spec(json!({
            "type": "image-generate", "prompt": "portrait"
        }))
        .expect("omitted image options");
        let JobSpec::ImageGenerate(omitted) = omitted else {
            panic!("image spec");
        };
        assert_eq!(omitted.n, None);
        assert_eq!(omitted.seed, None);

        let speech = json!({
            "type": "speech-synthesize", "text": "hello", "language": "", "audioFormat": "",
            "sampleRateHz": 0, "speed": 0, "pitch": -24, "volume": 4, "emotion": "",
            "voiceRef": null, "timingMode": "none", "voiceRenderHints": null
        });
        assert!(parse_job_spec(speech.clone()).is_ok());
        let mut invalid_pitch = speech.as_object().unwrap().clone();
        invalid_pitch.insert("pitch".to_string(), json!(-24.1));
        assert!(parse_job_spec(JsonValue::Object(invalid_pitch)).is_err());
        let mut invalid_speed = speech.as_object().unwrap().clone();
        invalid_speed.insert("speed".to_string(), json!(4.1));
        assert!(parse_job_spec(JsonValue::Object(invalid_speed)).is_err());
    }

    #[test]
    fn image_job_seed_preserves_random_sentinel_and_existing_fixed_inputs() {
        let image = |seed| {
            let mut value = json!({
                "type": "image-generate", "prompt": "portrait", "size": "512x512"
            });
            if let Some(seed) = seed {
                value["seed"] = json!(seed);
            }
            value
        };
        for seed in [None, Some(-1_i64), Some(0), Some(i32::MAX as i64)] {
            let JobSpec::ImageGenerate(parsed) = parse_job_spec(image(seed)).expect("admitted seed") else {
                panic!("image Job spec");
            };
            assert_eq!(parsed.seed, seed);
        }
        for seed in [-2_i64, i32::MIN as i64, i32::MAX as i64 + 1] {
            assert!(parse_job_spec(image(Some(seed))).is_err());
        }
    }

    #[test]
    fn video_seed_uses_the_canonical_unsigned_32_bit_range_with_random_sentinel() {
        let video = |seed| {
            json!({
                "type": "video-generate", "prompt": "draw a moon", "negativePrompt": "",
                "mode": "t2v", "inputs": [],
                "options": { "resolution": "720p", "ratio": "16:9", "seed": seed }
            })
        };

        assert!(parse_job_spec(video(-1)).is_ok());
        assert!(parse_job_spec(video(4_294_967_295_i64)).is_ok());
        assert!(parse_job_spec(video(4_294_967_296_i64)).is_err());
    }

    #[test]
    fn upload_artifact_mime_accepts_supported_images_and_video_containers() {
        for mime in ["image/png", "image/jpeg", "image/webp", "image/gif"] {
            assert!(valid_upload_mime(mime));
        }
        assert!(valid_upload_mime("video/mp4"));
        assert!(valid_upload_mime("video/webm"));
        assert!(valid_upload_mime("video/quicktime"));
        assert!(!valid_upload_mime("video/unknown"));
        assert!(!valid_upload_mime(" IMAGE/PNG "));
    }

    #[test]
    fn artifact_projection_rejects_inline_size_mismatch_and_excess_bytes() {
        let artifact = LocalAppScenarioArtifact {
            artifact_id: "artifact-1".to_string(),
            mime_type: "image/png".to_string(),
            bytes: vec![1, 2],
            size_bytes: 3,
            sha256: "abc".to_string(),
            ..Default::default()
        };
        assert!(project_artifacts(vec![artifact]).is_err());
    }

    #[test]
    fn image_artifact_projection_preserves_only_the_typed_seed() {
        let artifact = LocalAppScenarioArtifact {
            artifact_id: "artifact-seeded".to_string(),
            mime_type: "image/png".to_string(),
            size_bytes: 1,
            seed: Some(41),
            ..Default::default()
        };
        let projected = project_artifacts(vec![artifact]).expect("project image seed");
        assert_eq!(projected[0].get("seed"), Some(&json!(41)));

        let non_image = LocalAppScenarioArtifact {
            artifact_id: "artifact-audio".to_string(),
            mime_type: "audio/wav".to_string(),
            size_bytes: 1,
            seed: Some(41),
            ..Default::default()
        };
        assert!(project_artifacts(vec![non_image]).is_err());
    }

    #[test]
    fn speech_alignment_projection_preserves_zero_and_rejects_missing_units() {
        let audio = |unit| LocalAppScenarioArtifact {
            artifact_id: "aligned-audio".to_string(), mime_type: "audio/wav".to_string(), size_bytes: 58,
            speech_alignment: Some(crate::generated::SpeechAlignment { unit, tokens: vec![
                crate::generated::SpeechAlignmentToken { token: "Hello".to_string(), start_ms: 0, end_ms: 400 },
                crate::generated::SpeechAlignmentToken { token: " ".to_string(), start_ms: 400, end_ms: 650 },
                crate::generated::SpeechAlignmentToken { token: "Nimi".to_string(), start_ms: 650, end_ms: 1050 },
            ] }), ..Default::default()
        };
        let projected = project_artifacts(vec![audio(1)]).expect("typed alignment");
        assert_eq!(projected[0]["speechAlignment"]["tokens"][0]["startMs"], json!(0));
        assert_eq!(projected[0]["speechAlignment"]["tokens"][1]["token"], json!(" "));
        assert!(project_artifacts(vec![audio(0)]).is_err());
        let mut invalid = audio(1); invalid.speech_alignment.as_mut().unwrap().tokens[0].end_ms = -1;
        assert!(project_artifacts(vec![invalid]).is_err());
        let mut image = audio(1); image.mime_type = "image/png".to_string();
        assert!(project_artifacts(vec![image]).is_err());
    }

    #[test]
    fn retrieval_image_batches_keep_order_and_exclude_text() {
        let images = ["second", "first", "second"];
        let embed = json!({"type": "text-embed", "imageArtifactIds": images});
        assert!(matches!(parse_execute_spec(embed).unwrap(), ExecuteSpec::TextEmbed(spec)
            if spec.inputs.is_empty() && spec.image_artifact_ids == images));
        let rerank = json!({"type": "text-rerank", "query": "diagram", "imageArtifactIds": images});
        assert!(matches!(parse_execute_spec(rerank).unwrap(), ExecuteSpec::TextRerank(spec)
            if spec.documents.is_empty() && spec.image_artifact_ids == images));
        assert!(parse_execute_spec(json!({"type": "text-embed", "inputs": ["text"], "imageArtifactIds": images})).is_err());
        assert!(parse_execute_spec(json!({"type": "text-rerank", "query": "diagram", "documents": ["text"], "imageArtifactIds": images})).is_err());
    }

    #[test]
    fn rerank_preserves_query_and_document_whitespace() {
        let input = json!({"type": "text-rerank", "query": " 北京 ", "documents": ["  重复\n", "  重复\n"]});
        assert!(matches!(parse_execute_spec(input), Ok(ExecuteSpec::TextRerank(spec))
            if spec.query == " 北京 " && spec.documents == ["  重复\n", "  重复\n"]));
        assert!(parse_execute_spec(json!({"type": "text-rerank", "query": "北京", "documents": [" \n"]})).is_err());
    }

    #[test]
    fn job_projection_is_a_closed_scenario_and_status_whitelist() {
        let mut job = LocalAppScenarioJob {
            job_id: "job-1".to_string(),
            scenario_type: ScenarioType::ImageGenerate as i32,
            status: ScenarioJobStatus::Running as i32,
            progress_total_steps: 1,
            reason_code: crate::generated::ReasonCode::Unspecified as i32,
            ..Default::default()
        };
        assert!(project_job(job.clone()).is_ok());
        job.scenario_type = ScenarioType::MusicGenerate as i32;
        assert!(project_job(job.clone()).is_ok());
        let effect = parse_job_spec(json!({"type": "sound-effect-generate", "prompt": "窗外的雨", "durationSeconds": 2.5, "loop": true, "promptInfluence": 0})).unwrap();
        assert!(matches!(effect, JobSpec::SoundEffectGenerate(spec) if spec.prompt == "窗外的雨" && spec.r#loop && spec.duration_seconds == Some(2.5) && spec.prompt_influence == Some(0.0)));
        assert!(parse_job_spec(json!({"type":"sound-effect-generate","prompt":"rain","model":"untrusted"})).is_err());

        job.scenario_type = ScenarioType::WorldGenerate as i32;
        assert!(project_job(job).is_ok());

        assert!(parse_job_spec(json!({
            "type": "world-generate", "prompt": "a botanical conservatory", "displayName": "Garden"
        }))
        .is_ok());
        assert!(parse_job_spec(json!({
            "type": "world-generate", "prompt": "a botanical conservatory", "displayName": "Garden", "provider": "forbidden"
        })).is_err());
        for projection in ["ordinary", "equirectangular-360"] {
            assert!(parse_job_spec(json!({"type":"world-generate","prompt":"","displayName":"","image":{"artifactId":"owned-image","projection":projection}})).is_ok());
            let omitted_prompt = parse_job_spec(json!({
                "type": "world-generate",
                "displayName": "From Image",
                "image": {"artifactId": "owned-image", "projection": projection}
            }))
            .expect("image-conditioned world-generate allows omitted prompt");
            assert!(matches!(omitted_prompt, JobSpec::WorldGenerate(spec) if spec.text_prompt.is_empty() && !spec.inputs.is_empty()));
        }
        assert!(parse_job_spec(json!({"type": "world-generate", "displayName": "No Input"})).is_err());
        for image in [json!({"artifactId":"owned-image"}), json!({"artifactId":"owned-image","projection":"auto"}), json!({"artifactId":"owned-image","projection":"ordinary","uri":"https://example.invalid/input.png"}), json!({"mediaAssetId":"provider-id","projection":"ordinary"})] {
            assert!(parse_job_spec(json!({"type":"world-generate","prompt":"","displayName":"","image":image})).is_err());
        }

        assert!(parse_job_spec(json!({
            "type": "music-generate",
            "prompt": "bright synth-pop",
            "lyrics": "[Verse]\nCity lights are waking."
        }))
        .is_ok());
        assert!(parse_job_spec(json!({
            "type": "music-generate",
            "prompt": "bright synth-pop",
            "lyrics": "[Verse]\nCity lights are waking.",
            "model": "forbidden"
        }))
        .is_err());
    }

    #[test]
    fn music_duration_is_optional_bounded_and_preserved_in_the_typed_request() {
        for duration in [None, Some(1), Some(120), Some(600)] {
            let mut input = json!({
                "type": "music-generate", "prompt": "bright synth-pop", "lyrics": "City lights"
            });
            if let Some(seconds) = duration {
                input["durationSeconds"] = json!(seconds);
            }
            let JobSpec::MusicGenerate(spec) = parse_job_spec(input).expect("valid music input") else {
                panic!("expected music spec");
            };
            assert_eq!(spec.duration_seconds, duration.unwrap_or(0));
        }
        for duration in [json!(0), json!(-1), json!(601), json!(1.5), json!(null)] {
            assert!(parse_job_spec(json!({
                "type": "music-generate", "prompt": "bright synth-pop", "lyrics": "City lights",
                "durationSeconds": duration
            }))
            .is_err());
        }
    }

    #[test]
    fn interrupted_job_keeps_typed_cause_with_the_public_reason_token() {
        let timestamp = prost_types::Timestamp {
            seconds: 1_800_000_000,
            nanos: 0,
        };
        let mut job = LocalAppScenarioJob {
            job_id: "job-locate-interrupted".to_string(),
            scenario_type: ScenarioType::VisionLocate as i32,
            status: ScenarioJobStatus::Failed as i32,
            reason_code: crate::generated::ReasonCode::AiExecutionInterrupted as i32,
            trace_id: "trace-locate".to_string(),
            created_at: Some(timestamp.clone()),
            updated_at: Some(timestamp),
            interruption: Some(ExecutionInterruption {
                cause: ExecutionInterruptionCause::RuntimeRestart as i32,
                resubmit_disposition: ExecutionResubmitDisposition::CallerMayResubmit as i32,
            }),
            ..Default::default()
        };
        let projected = project_job(job.clone()).expect("interrupted Job");
        assert_eq!(projected["reasonCode"], "ai-execution-interrupted");
        assert_eq!(
            projected["interruption"],
            json!({"cause":"runtime-restart", "resubmitDisposition":"caller-may-resubmit"})
        );
        job.interruption = None;
        assert!(project_job(job).is_err());
    }

    #[test]
    fn music_running_job_event_projects_through_the_protected_stream_contract() {
        let timestamp = prost_types::Timestamp {
            seconds: 1_800_000_000,
            nanos: 0,
        };
        let job = LocalAppScenarioJob {
            job_id: "job-music-1".to_string(),
            scenario_type: ScenarioType::MusicGenerate as i32,
            status: ScenarioJobStatus::Running as i32,
            reason_code: crate::generated::ReasonCode::ActionExecuted as i32,
            trace_id: "trace-music-1".to_string(),
            created_at: Some(timestamp.clone()),
            updated_at: Some(timestamp.clone()),
            ..Default::default()
        };
        let event = LocalAppScenarioJobEvent {
            event_type: ScenarioJobEventType::ScenarioJobEventRunning as i32,
            sequence: 1,
            trace_id: "trace-music-1".to_string(),
            timestamp: Some(timestamp),
            job: Some(job),
        };

        assert!(project_job_event(event).is_ok());
    }

    #[test]
    fn voice_create_result_is_published_only_for_terminal_success() {
        let timestamp = prost_types::Timestamp {
            seconds: 1_800_000_000,
            nanos: 0,
        };
        let job = LocalAppScenarioJob {
            job_id: "job-voice-create".to_string(),
            scenario_type: ScenarioType::VoiceCreate as i32,
            status: ScenarioJobStatus::Submitted as i32,
            reason_code: crate::generated::ReasonCode::ActionExecuted as i32,
            trace_id: "trace-voice-create".to_string(),
            created_at: Some(timestamp.clone()),
            updated_at: Some(timestamp.clone()),
            ..Default::default()
        };
        let asset = LocalAppVoiceAsset {
            voice_asset_id: "voice-asset-1".to_string(),
            creation_source: VoiceCreationSource::ReferenceAudio as i32,
            status: VoiceAssetStatus::Active as i32,
            created_at: Some(timestamp.clone()),
            updated_at: Some(timestamp),
            expires_at: None,
        };
        let reference = VoiceReference {
            kind: VoiceReferenceKind::VoiceAsset as i32,
            reference: Some(VoiceReferenceValue::VoiceAssetId(
                "voice-asset-1".to_string(),
            )),
        };

        assert!(validate_voice_job_result(&job, None, None).is_ok());
        assert!(validate_voice_job_result(&job, Some(&asset), Some(&reference)).is_err());
        let mut completed = job.clone();
        completed.status = ScenarioJobStatus::Completed as i32;
        assert!(validate_voice_job_result(&completed, None, None).is_err());
        assert!(validate_voice_job_result(&completed, Some(&asset), Some(&reference)).is_ok());
        let mut inactive = asset.clone();
        inactive.status = VoiceAssetStatus::Failed as i32;
        assert!(validate_voice_job_result(&completed, Some(&inactive), Some(&reference)).is_err());
        let mut failed = job.clone();
        failed.status = ScenarioJobStatus::Failed as i32;
        assert!(validate_voice_job_result(&failed, None, None).is_ok());
        assert!(project_job(job).is_ok());
        assert!(project_voice_asset(asset.clone()).is_ok());
        assert!(project_voice_asset_reference(reference.clone()).is_ok());
        assert!(validate_voice_asset_reference_pair(Some(&asset), Some(&reference)).is_ok());
    }
}

// @nimi-authority: rule.nimi.runtime.ai-provider.audio-separation
// @nimi-authority: rule.nimi.runtime.ai-provider.text-annotation
fn project_text_annotation(value: &crate::generated::TextAnnotationResult) -> Result<JsonValue, LocalAppOperationError> {
    if value.documents.is_empty() || value.documents.len() > 64 { return Err(untrusted()); }
    let mut bytes = 0usize;
    let mut count = 0usize;
    let language = &value.documents[0].language;
    if !(2..=16).contains(&language.len()) || !language.bytes().all(|c| c.is_ascii_lowercase() || c == b'-') { return Err(untrusted()); }
    let mut documents = Vec::new();
    for doc in &value.documents {
        bytes += doc.text.len();
        count += doc.tokens.len();
        if bytes > 524288 || count > 65536 || &doc.language != language || (!doc.text.is_empty() && doc.tokens.is_empty()) { return Err(untrusted()); }
        let source: Vec<char> = doc.text.chars().collect();
        let mut end = 0usize;
        let mut tokens = Vec::new();
        for token in &doc.tokens {
            let start = token.start as usize;
            let stop = token.end as usize;
            if start < end || stop <= start || stop > source.len() || token.head_index as usize >= doc.tokens.len()
                || token.part_of_speech.is_empty() || token.part_of_speech.len() > 128 || token.part_of_speech.trim() != token.part_of_speech
                || token.dependency.is_empty() || token.dependency.len() > 128 || token.dependency.trim() != token.dependency {
                return Err(untrusted());
            }
            if source[start..stop].iter().collect::<String>() != token.text || !source[end..start].iter().all(|c| c.is_whitespace()) { return Err(untrusted()); }
            end = stop;
            tokens.push(json!({"text": token.text, "start": token.start, "end": token.end, "headIndex": token.head_index,
                "partOfSpeech": token.part_of_speech, "dependency": token.dependency, "isPunctuation": token.is_punctuation}));
        }
        if !source[end..].iter().all(|c| c.is_whitespace()) { return Err(untrusted()); }
        let mut end = 0u32;
        let mut sentences = Vec::new();
        for sentence in &doc.sentences {
            if sentence.start_token != end || sentence.end_token <= sentence.start_token || sentence.end_token as usize > doc.tokens.len() { return Err(untrusted()); }
            end = sentence.end_token;
            sentences.push(json!({"startToken": sentence.start_token, "endToken": sentence.end_token}));
        }
        if end as usize != doc.tokens.len() { return Err(untrusted()); }
        documents.push(json!({"text": doc.text, "language": doc.language, "tokens": tokens, "sentences": sentences}));
    }
    let result = json!({"documents": documents});
    if serde_json::to_vec(&result).map_err(|_| untrusted())?.len() > 16*1024*1024 { return Err(untrusted()); }
    Ok(result)
}

#[cfg(test)]
mod text_annotation_tests {
    use super::*;

    #[test]
    fn long_annotation_document_is_not_cut_at_the_former_limits() {
        let tokens: Vec<crate::generated::TextAnnotationToken> = (0..9000).map(|i| crate::generated::TextAnnotationToken {
            text: "annotation".into(), start: i*11, end: i*11+10, head_index: 0,
            part_of_speech: "NOUN".into(), dependency: "dep".into(), is_punctuation: false,
        }).collect();
        let text = vec!["annotation"; tokens.len()].join(" ");
        let input = json!({"type":"text-annotate","language":"en","texts":[text]});
        assert!(parse_job_spec(input).is_ok());
        let result = crate::generated::TextAnnotationResult { documents: vec![crate::generated::TextAnnotationDocument {
            text, language: "en".into(), sentences: vec![crate::generated::TextAnnotationSentence { start_token: 0, end_token: tokens.len() as u32 }], tokens,
        }] };
        assert!(project_text_annotation(&result).is_ok());
    }

    #[test]
    fn text_annotation_keeps_unicode_source_and_validates_heads() {
        let input = json!({"type": "text-annotate", "language": "en", "texts": [" 😀 hi ", ""]});
        let JobSpec::TextAnnotate(spec) = parse_job_spec(input).unwrap() else { panic!("wrong spec"); };
        assert_eq!(spec.texts, vec![" 😀 hi ", ""]);
        let mut result = crate::generated::TextAnnotationResult { documents: vec![crate::generated::TextAnnotationDocument {
            text: " 😀 hi ".into(), language: "en".into(),
            tokens: vec![
                crate::generated::TextAnnotationToken { text: "😀".into(), start: 1, end: 2, head_index: 1, part_of_speech: "INTJ".into(), dependency: "intj".into(), is_punctuation: false },
                crate::generated::TextAnnotationToken { text: "hi".into(), start: 3, end: 5, head_index: 1, part_of_speech: "INTJ".into(), dependency: "ROOT".into(), is_punctuation: false },
            ], sentences: vec![crate::generated::TextAnnotationSentence { start_token: 0, end_token: 2 }],
        }] };
        assert_eq!(project_text_annotation(&result).unwrap()["documents"][0]["text"], " 😀 hi ");
        result.documents[0].tokens[0].head_index = 3;
        assert!(project_text_annotation(&result).is_err());
    }
}

fn project_audio_separation(value: &crate::generated::AudioSeparation, artifacts: &[LocalAppScenarioArtifact]) -> Result<JsonValue, LocalAppOperationError> {
    if artifacts.len() != 2 + value.instrument_parts.len() || value.vocals_artifact_id.is_empty() || value.background_artifact_id.is_empty()
        || value.vocals_artifact_id == value.background_artifact_id
        || value.vocals_artifact_id != artifacts[0].artifact_id || value.background_artifact_id != artifacts[1].artifact_id {
        return Err(untrusted());
    }
    for artifact in artifacts {
        if !artifact.mime_type.starts_with("audio/") || artifact.size_bytes <= 0 || artifact.sample_rate_hz <= 0
            || artifact.channels <= 0 || artifact.duration_ms < 0 { return Err(untrusted()); }
    }
    if artifacts[0].sample_rate_hz != artifacts[1].sample_rate_hz || artifacts[0].channels != artifacts[1].channels
        || artifacts[0].duration_ms != artifacts[1].duration_ms { return Err(untrusted()); }
    let mut parts = Vec::new();
    let mut kinds = std::collections::HashSet::new();
    for part in &value.instrument_parts {
        require_runtime_identifier(&part.artifact_id)?;
        let kind = match crate::generated::AudioInstrumentPartKind::try_from(part.part).map_err(|_| untrusted())? {
            crate::generated::AudioInstrumentPartKind::Drums => "DRUMS",
            crate::generated::AudioInstrumentPartKind::Bass => "BASS",
            crate::generated::AudioInstrumentPartKind::Other => "OTHER",
            _ => return Err(untrusted()),
        };
        if !kinds.insert(kind) || part.artifact_id == value.vocals_artifact_id || part.artifact_id == value.background_artifact_id
            || parts.iter().any(|entry: &JsonValue| entry["artifactId"] == part.artifact_id) { return Err(untrusted()); }
        if let Some(artifact) = artifacts.iter().find(|artifact| artifact.artifact_id == part.artifact_id) {
            if artifact.sample_rate_hz != artifacts[0].sample_rate_hz || artifact.channels != artifacts[0].channels
                || artifact.duration_ms != artifacts[0].duration_ms { return Err(untrusted()); }
        } else { return Err(untrusted()); }
        parts.push(json!({"kind": kind, "artifactId": part.artifact_id}));
    }
    let mut output = json!({"vocalsArtifactId": value.vocals_artifact_id, "backgroundArtifactId": value.background_artifact_id});
    if !parts.is_empty() { output["instrumentParts"] = json!(parts); }
    Ok(output)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.speech-transcription-result
fn project_transcription(
    value: &crate::generated::SpeechTranscript,
) -> Result<JsonValue, LocalAppOperationError> {
    let status = match crate::generated::SpeechTranscriptStatus::try_from(value.status)
        .map_err(|_| untrusted())?
    {
        crate::generated::SpeechTranscriptStatus::Transcribed => "transcribed",
        crate::generated::SpeechTranscriptStatus::NoSpeech => "no-speech",
        _ => return Err(untrusted()),
    };
    if value.text.len() > MAX_TRANSCRIPTION_TEXT_BYTES
        || value.text.trim() != value.text
        || value.language.trim() != value.language
        || value.language.len() > 64
        || value.words.len() > 16384
    {
        return Err(untrusted());
    }
    if status == "no-speech" {
        if !value.text.is_empty() || !value.language.is_empty() || !value.words.is_empty() {
            return Err(untrusted());
        }
    } else if value.text.is_empty() {
        return Err(untrusted());
    }
    let mut previous_start = 0.0;
    let mut words = Vec::with_capacity(value.words.len());
    for word in &value.words {
        if word.text.trim().is_empty()
            || !word.start_seconds.is_finite()
            || !word.end_seconds.is_finite()
            || word.start_seconds < previous_start
            || word.end_seconds < word.start_seconds
        {
            return Err(untrusted());
        }
        previous_start = word.start_seconds;
        words.push(json!({"text": word.text, "startSeconds": word.start_seconds, "endSeconds": word.end_seconds}));
    }
    let mut result =
        json!({"status": status, "text": value.text, "language": value.language, "words": words});
    if let Some(diarization)=&value.diarization {
        let state=match crate::generated::SpeechDiarizationStatus::try_from(diarization.status).map_err(|_|untrusted())? {
            crate::generated::SpeechDiarizationStatus::Diarized=>"diarized",
            crate::generated::SpeechDiarizationStatus::NoSpeakers=>"no-speakers",
            _=>return Err(untrusted()),
        };
        if !diarization.duration_seconds.is_finite()||diarization.duration_seconds<=0.0||diarization.intervals.len()>16384||
            (state=="diarized" && diarization.intervals.is_empty())||(state=="no-speakers" && !diarization.intervals.is_empty())||(status=="no-speech" && state=="diarized") { return Err(untrusted()); }
        let mut previous=0.0;let mut intervals=Vec::with_capacity(diarization.intervals.len());
        for interval in &diarization.intervals {
            if interval.speaker_id.is_empty()||interval.speaker_id.trim()!=interval.speaker_id||interval.speaker_id.len()>128||!interval.start_seconds.is_finite()||!interval.end_seconds.is_finite()||interval.start_seconds<previous||interval.end_seconds<=interval.start_seconds||interval.end_seconds>diarization.duration_seconds { return Err(untrusted()); }
            previous=interval.start_seconds;
            intervals.push(json!({"speakerId":interval.speaker_id,"startSeconds":interval.start_seconds,"endSeconds":interval.end_seconds}));
        }
        result["diarization"]=json!({"status":state,"durationSeconds":diarization.duration_seconds,"intervals":intervals});
    }
    if serde_json::to_vec(&result).map_err(|_| untrusted())?.len() > MAX_TRANSCRIPTION_TEXT_BYTES {
        return Err(untrusted());
    }
    Ok(result)
}

#[cfg(test)]
mod document_tests {
    use super::*;

    #[test]
    fn document_inputs_keep_their_distinct_wire_variants() {
        let layout = parse_job_spec(json!({"type":"document-layout","imageArtifactId":"page-one"})).unwrap();
        assert!(matches!(layout, JobSpec::DocumentLayout(ref spec) if spec.image_artifact_id == "page-one"));
        let ocr = parse_job_spec(json!({"type":"document-ocr","imageArtifactId":"page-two","languages":["eng","chi_sim"]})).unwrap();
        assert!(matches!(ocr, JobSpec::DocumentOcr(ref spec) if spec.languages == ["eng","chi_sim"]));
        let bcp47 = parse_job_spec(json!({"type":"document-ocr","imageArtifactId":"page-three","languages":["en","zh-CN","zh-Hant"]})).unwrap();
        assert!(matches!(bcp47, JobSpec::DocumentOcr(ref spec) if spec.languages == ["en","zh-CN","zh-Hant"]));
        assert!(parse_job_spec(json!({"type":"document-ocr","imageArtifactId":"p","languages":["eng","eng"]})).is_err());
    }
}

#[cfg(test)]
mod transcription_tests {
    use super::*;

    #[test]
    fn local_transcription_uses_canonical_speech_transcribe_and_rejects_retired_type() {
        let retired_spec = json!({
            "type": "local-speech-transcribe",
            "mimeType": "audio/wav",
            "language": "zh",
            "prompt": "",
            "responseFormat": "",
            "timestamps": true,
            "inputs": [{ "role": "source", "ref": { "artifactId": "audio-local-1" }, "mediaKind": "audio" }]
        });
        assert!(parse_job_spec(retired_spec).is_err());

        let retired_local_only = json!({
            "type": "speech-transcribe",
            "mimeType": "audio/wav",
            "language": "zh",
            "timestamps": true,
            "localOnly": true,
            "inputs": [{ "role": "source", "ref": { "artifactId": "audio-local-1" }, "mediaKind": "audio" }]
        });
        assert!(parse_job_spec(retired_local_only).is_err());

        let canonical_local = json!({
            "type": "speech-transcribe",
            "mimeType": "audio/wav",
            "language": "zh",
            "timestamps": true,
            "inputs": [{ "role": "source", "ref": { "artifactId": "audio-local-1" }, "mediaKind": "audio" }]
        });
        let JobSpec::SpeechTranscribe(explicit) = parse_job_spec(canonical_local).unwrap() else {
            panic!("canonical speech-transcribe");
        };
        assert_eq!(explicit.timestamps, Some(true));
        assert_eq!(explicit.language, "zh");
        assert_eq!(explicit.inputs.len(), 1);

        let default_cloud = json!({
            "type": "speech-transcribe",
            "mimeType": "audio/wav",
            "inputs": [{ "role": "source", "ref": { "httpsUrl": "https://cdn.example.test/clip.wav" }, "mediaKind": "audio" }]
        });
        let JobSpec::SpeechTranscribe(default_spec) = parse_job_spec(default_cloud).unwrap() else {
            panic!("speech-transcribe default");
        };
        assert_eq!(default_spec.inputs.len(), 1);

        // Execute text-generate uses pure LocalAppTextTurnSpec (no nested selection/routePolicy).
        assert!(parse_execute_spec(json!({
            "type": "text-generate",
            "messages": [{"role": "user", "text": "hello"}],
        }))
        .is_ok());
        assert!(parse_execute_spec(json!({
            "type": "text-generate",
            "selection": {"slotId": "main"},
            "messages": [{"role": "user", "text": "hello"}],
        }))
        .is_err());
        assert!(parse_execute_spec(json!({
            "type": "text-generate",
            "routePolicy": "local-only",
            "messages": [{"role": "user", "text": "hello"}],
        }))
        .is_err());

        // AppTextConfigCapture projects slotId (never configRef).
        let mut delta_bytes = 0usize;
        let completed = project_text_turn_event(
            crate::generated::StreamLocalAppTextTurnEvent {
                sequence: 1,
                trace_id: "trace-slot-1".into(),
                payload: Some(TextTurnPayload::Completed(
                    crate::generated::LocalAppTextTurnCompleted {
                        configuration: Some(crate::generated::AppTextConfigCapture {
                            slot_id: "chat_fast".into(),
                            revision: "7".into(),
                            local_loadout_ref: Some("loadout-1".into()),
                            local_loadout_revision: Some("rev-3".into()),
                        }),
                        finish_reason: 1,
                        usage: None,
                    },
                )),
            },
            1,
            &mut delta_bytes,
        )
        .unwrap();
        assert_eq!(
            completed["configuration"],
            json!({
                "slotId": "chat_fast",
                "revision": "7",
                "localLoadoutRef": "loadout-1",
                "localLoadoutRevision": "rev-3",
            })
        );
        assert!(project_text_turn_event(
            crate::generated::StreamLocalAppTextTurnEvent {
                sequence: 1,
                trace_id: "trace-slot-bad".into(),
                payload: Some(TextTurnPayload::Completed(
                    crate::generated::LocalAppTextTurnCompleted {
                        configuration: Some(crate::generated::AppTextConfigCapture {
                            slot_id: "INVALID".into(),
                            revision: "7".into(),
                            local_loadout_ref: None,
                            local_loadout_revision: None,
                        }),
                        finish_reason: 1,
                        usage: None,
                    },
                )),
            },
            1,
            &mut delta_bytes,
        )
        .is_err());

        // Retired audioSource and missing/empty inputs fail closed.
        for invalid in [
            json!({
                "type": "speech-transcribe",
                "mimeType": "audio/wav",
                "audioSource": {"type": "bytes", "bytes": base64_bytes_output(&[1, 2, 3])}
            }),
            json!({
                "type": "speech-transcribe",
                "mimeType": "audio/wav",
                "audioSource": {"type": "uri", "uri": "https://cdn.example.test/clip.wav"}
            }),
            json!({
                "type": "speech-transcribe",
                "mimeType": "audio/wav",
                "inputs": []
            }),
            json!({
                "type": "speech-transcribe",
                "mimeType": "audio/wav"
            }),
        ] {
            assert!(parse_job_spec(invalid).is_err());
        }
    }

    #[test]
    fn inline_media_bytes_cross_as_bounded_standard_base64() {
        // The supported upper bound decodes byte-for-byte; one more byte and
        // any other shape (array, object, non-canonical base64) is rejected.
        let audio: Vec<u8> = (0..MAX_ARTIFACT_BYTES).map(|index| (index % 251) as u8).collect();
        let encoded = base64_bytes_output(&audio);
        assert_eq!(base64_bytes_input(&encoded, MAX_ARTIFACT_BYTES).unwrap(), audio);
        let over = vec![1u8; MAX_ARTIFACT_BYTES + 1];
        assert!(base64_bytes_input(&base64_bytes_output(&over), MAX_ARTIFACT_BYTES).is_err());
        for invalid in [json!(""), json!("AQID="), json!("AQ!D"), json!([1, 2, 3]), json!({"0": 1})] {
            assert!(base64_bytes_input(&invalid, MAX_ARTIFACT_BYTES).is_err(), "{invalid}");
        }
    }

    #[test]
    fn artifact_bytes_project_as_standard_base64() {
        let artifact = LocalAppScenarioArtifact {
            artifact_id: "artifact-audio".to_string(),
            mime_type: "audio/wav".to_string(),
            bytes: vec![0, 1, 254, 255],
            size_bytes: 4,
            sha256: "abc".to_string(),
            ..Default::default()
        };
        let projected = project_artifacts(vec![artifact]).unwrap();
        assert_eq!(projected[0]["bytes"], json!("AAH+/w=="));
    }
    #[test]
    fn separation_input_and_pair_keep_only_their_admitted_shape() {
        let input = json!({
            "type": "audio-separate",
            "mimeType": "audio/wav",
            "inputs": [{"role": "source", "ref": {"artifactId": "source-audio-1"}, "mediaKind": "audio"}]
        });
        let JobSpec::AudioSeparate(parsed) = parse_job_spec(input.clone()).unwrap() else {
            panic!("expected audio separate spec");
        };
        assert_eq!(parsed.inputs.len(), 1);
        assert_eq!(parsed.inputs[0].role, MediaInputRole::Source as i32);
        assert!(matches!(
            parse_job_spec(json!({
                "type": "audio-separate",
                "mimeType": "",
                "inputs": [{"role": "source", "ref": {"artifactId": "owned-audio"}, "mediaKind": "audio"}]
            })).unwrap(),
            JobSpec::AudioSeparate(spec) if spec.mime_type.is_empty() && !spec.inputs.is_empty()
        ));
        assert!(parse_job_spec(json!({
            "type": "audio-separate",
            "mimeType": " audio/wav ",
            "inputs": [{"role": "source", "ref": {"artifactId": "owned-audio"}, "mediaKind": "audio"}]
        })).is_err());
        // Retired sourceAudio shim and inline audioSource are rejected.
        assert!(parse_job_spec(json!({"type": "audio-separate", "mimeType": "audio/wav", "sourceAudio": {"artifactId": "source-audio-1"}})).is_err());
        let inline_bytes = json!({"type": "audio-separate", "mimeType": "audio/wav", "audioSource": {"type": "bytes", "bytes": "AQID"}});
        assert!(parse_job_spec(inline_bytes).is_err());
        assert!(parse_job_spec(json!({"type": "audio-separate", "mimeType": "", "audioSource": {"type": "bytes", "bytes": "AQID"}})).is_err());
        // audio-separate rejects audioRange exceeding 57_600_000 frames.
        assert!(parse_job_spec(json!({
            "type": "audio-separate",
            "mimeType": "audio/wav",
            "inputs": [{
                "role": "source",
                "ref": {"artifactId": "owned-audio"},
                "mediaKind": "audio",
                "attributes": {"audioRange": {"startFrame": "57600001", "endFrame": "57616001"}}
            }]
        })).is_err());
        let mut invalid_input = input;
        invalid_input["provider"] = json!("private-provider");
        assert!(parse_job_spec(invalid_input).is_err());
        let mut artifacts: Vec<LocalAppScenarioArtifact> = ["vocals-1", "background-1"].into_iter().map(|id| LocalAppScenarioArtifact {
            artifact_id: id.into(), mime_type: "audio/wav".into(), size_bytes: 192044, sample_rate_hz: 48000,
            channels: 1, duration_ms: 1000, ..Default::default()
        }).collect();
        let value = crate::generated::AudioSeparation { vocals_artifact_id: "vocals-1".into(), background_artifact_id: "background-1".into(), instrument_parts: vec![] };
        assert_eq!(project_audio_separation(&value, &artifacts).unwrap()["backgroundArtifactId"], "background-1");
        artifacts[1].duration_ms = 900;
        assert!(project_audio_separation(&value, &artifacts).is_err());
    }

    #[test]
    fn speaker_representation_preserves_space_and_rejects_nonterminal_or_invalid_output() {
        let input = json!({
            "type": "audio-speaker-embed",
            "mimeType": "audio/wav",
            "inputs": [{"role": "source", "ref": {"artifactId": "speaker-audio-1"}, "mediaKind": "audio"}]
        });
        let JobSpec::AudioSpeakerEmbed(parsed) = parse_job_spec(input.clone()).unwrap() else {
            panic!("expected audio speaker embed spec");
        };
        assert_eq!(parsed.inputs.len(), 1);
        assert!(matches!(
            parse_job_spec(json!({
                "type": "audio-speaker-embed",
                "mimeType": "",
                "inputs": [{"role": "source", "ref": {"artifactId": "owned-audio"}, "mediaKind": "audio"}]
            })).unwrap(),
            JobSpec::AudioSpeakerEmbed(spec) if spec.mime_type.is_empty() && !spec.inputs.is_empty()
        ));
        // P1-W02: speaker-embed admits ranges beyond 57_600_000 up to MAX_SAFE_INTEGER (numeric or canonical decimal string).
        let long_range = json!({
            "type": "audio-speaker-embed",
            "mimeType": "audio/wav",
            "inputs": [{
                "role": "source",
                "ref": {"artifactId": "speaker-audio-long"},
                "mediaKind": "audio",
                "attributes": {"audioRange": {"startFrame": "57600001", "endFrame": "9007199254740991"}}
            }]
        });
        let JobSpec::AudioSpeakerEmbed(long_parsed) = parse_job_spec(long_range).unwrap() else {
            panic!("expected long-range speaker embed spec");
        };
        assert_eq!(
            long_parsed.inputs[0]
                .attributes
                .as_ref()
                .and_then(|a| a.audio_range),
            Some(AudioFrameRange {
                start_frame: 57_600_001,
                end_frame: 9_007_199_254_740_991,
            })
        );
        assert!(parse_job_spec(json!({
            "type": "audio-speaker-embed",
            "mimeType": "audio/wav",
            "inputs": [{
                "role": "source",
                "ref": {"artifactId": "speaker-audio-overflow"},
                "mediaKind": "audio",
                "attributes": {"audioRange": {"startFrame": 1, "endFrame": 9_007_199_254_740_992_u64}}
            }]
        })).is_err());
        // Retired sourceAudio shim is rejected.
        assert!(parse_job_spec(json!({"type":"audio-speaker-embed", "mimeType":"audio/wav", "sourceAudio":{"artifactId":"speaker-audio-1"}})).is_err());
        assert!(parse_job_spec(json!({
            "type": "audio-speaker-embed",
            "mimeType": " audio/wav ",
            "inputs": [{"role": "source", "ref": {"artifactId": "owned-audio"}, "mediaKind": "audio"}]
        })).is_err());
        assert!(parse_job_spec(json!({"type": "audio-speaker-embed", "mimeType": "", "audioSource": {"type": "bytes", "bytes": "AQID"}})).is_err());
        let mut forbidden = input; forbidden["model"] = json!("private");
        assert!(parse_job_spec(forbidden).is_err());
        let mut job = LocalAppScenarioJob {
            job_id: "speaker-job".into(), scenario_type: ScenarioType::AudioSpeakerEmbed as i32,
            status: ScenarioJobStatus::Completed as i32, reason_code: crate::generated::ReasonCode::ActionExecuted as i32,
            speaker_embedding: Some(crate::generated::AudioSpeakerEmbedResult {
                vector: Some(crate::generated::EmbeddingVector { values: vec![0.25, -0.75] }), space_id: "speaker-space".into(),
            }), ..Default::default()
        };
        assert_eq!(project_job(job.clone()).unwrap()["speakerEmbedding"]["spaceId"], "speaker-space");
        job.status = ScenarioJobStatus::Running as i32;
        assert!(project_job(job.clone()).is_err());
        job.status = ScenarioJobStatus::Completed as i32;
        job.speaker_embedding.as_mut().unwrap().vector.as_mut().unwrap().values[0] = f64::NAN;
        assert!(project_job(job).is_err());
    }
    #[test]
    fn typed_transcription_projects_real_seconds_and_rejects_invalid_timing() {
        let mut value = crate::generated::SpeechTranscript {
            status: crate::generated::SpeechTranscriptStatus::Transcribed as i32,
            text: "hello".into(),
            language: "en".into(),
            words: vec![crate::generated::SpeechTranscriptWord {
                text: "hello".into(),
                start_seconds: 0.2,
                end_seconds: 0.8,
            }],
            diarization:None,
        };
        let result = project_transcription(&value).expect("typed transcript");
        assert_eq!(result["words"][0]["startSeconds"], 0.2);

        // LocalAppScenarioJob projects canonical transcription.text without legacy transcriptionText.
        let completed_job = LocalAppScenarioJob {
            job_id: "job-transcribe-1".into(),
            scenario_type: ScenarioType::SpeechTranscribe as i32,
            status: ScenarioJobStatus::Completed as i32,
            reason_code: crate::generated::ReasonCode::ActionExecuted as i32,
            transcription: Some(value.clone()),
            ..Default::default()
        };
        let projected_job = project_job(completed_job.clone()).expect("completed transcription job");
        assert_eq!(projected_job["transcription"]["text"], "hello");
        assert!(projected_job.get("transcriptionText").is_none());
        let mut non_completed_job = completed_job;
        non_completed_job.status = ScenarioJobStatus::Running as i32;
        assert!(project_job(non_completed_job).is_err());

        value.words[0].end_seconds = 0.1;
        assert!(project_transcription(&value).is_err());
        value = crate::generated::SpeechTranscript {
            status: crate::generated::SpeechTranscriptStatus::NoSpeech as i32,
            ..Default::default()
        };
        assert_eq!(
            project_transcription(&value).unwrap()["status"],
            "no-speech"
        );
    }

    #[test]
    fn typed_diarization_retains_source_overlap_and_refuses_padding_or_unknown_status() {
        let mut value=crate::generated::SpeechTranscript { status:crate::generated::SpeechTranscriptStatus::Transcribed as i32,text:"declared text fixture".into(),diarization:Some(crate::generated::SpeechDiarization {status:crate::generated::SpeechDiarizationStatus::Diarized as i32,duration_seconds:8.0,intervals:vec![crate::generated::SpeechSpeakerInterval {speaker_id:"speaker_1".into(),start_seconds:0.6,end_seconds:6.8},crate::generated::SpeechSpeakerInterval {speaker_id:"speaker_2".into(),start_seconds:6.5,end_seconds:8.0}]}),..Default::default() };
        let result=project_transcription(&value).unwrap();
        assert_eq!(result["diarization"]["intervals"][1]["startSeconds"],6.5);
        value.diarization.as_mut().unwrap().intervals[1].end_seconds=8.0297;
        assert!(project_transcription(&value).is_err());
        value.diarization.as_mut().unwrap().intervals[1].end_seconds=8.0;
        value.diarization.as_mut().unwrap().status=0;
        assert!(project_transcription(&value).is_err());
    }

    #[test]
    fn get_job_response_projects_oneof_result_variants_with_independent_observation_issue() {
        use crate::generated::{
            DocumentLayoutRegion, DocumentLayoutResult, DocumentOcrResult, DocumentOcrWord,
            ScenarioJobObservationIssue, VisionLocatePoint, VisionLocation,
        };
        let ts = prost_types::Timestamp {
            seconds: 1_800_000_100,
            nanos: 0,
        };
        let issue = ScenarioJobObservationIssue {
            reason_code: crate::generated::ReasonCode::AiProviderUnavailable as i32,
            observed_at: Some(ts),
        };
        let base_job = |scenario_type: ScenarioType| LocalAppScenarioJob {
            job_id: "job-oneof-1".into(),
            scenario_type: scenario_type as i32,
            status: ScenarioJobStatus::Completed as i32,
            reason_code: crate::generated::ReasonCode::ActionExecuted as i32,
            trace_id: "trace-oneof-1".into(),
            created_at: Some(ts),
            updated_at: Some(ts),
            ..Default::default()
        };

        // 1. voice_create + independent observation_issue
        let voice_response = GetLocalAppScenarioJobResponse {
            job: Some(base_job(ScenarioType::VoiceCreate)),
            observation_issue: Some(issue.clone()),
            result: Some(GetJobResult::VoiceCreate(LocalAppVoiceCreateJobResult {
                asset: Some(LocalAppVoiceAsset {
                    voice_asset_id: "voice-asset-1".into(),
                    status: VoiceAssetStatus::Active as i32,
                    creation_source: VoiceCreationSource::ReferenceAudio as i32,
                    created_at: Some(ts),
                    updated_at: Some(ts),
                    expires_at: None,
                }),
                voice_reference: Some(VoiceReference {
                    kind: VoiceReferenceKind::VoiceAsset as i32,
                    reference: Some(VoiceReferenceValue::VoiceAssetId("voice-asset-1".into())),
                }),
            })),
        };
        let projected = project_get_job_response(voice_response).expect("voice_create response");
        assert_eq!(
            projected["voiceCreate"]["asset"]["voiceAssetId"],
            "voice-asset-1"
        );
        assert_eq!(
            projected["voiceCreate"]["voiceReference"]["voiceAssetId"],
            "voice-asset-1"
        );
        assert!(projected.get("asset").is_none());
        assert!(projected.get("voiceReference").is_none());
        assert_eq!(
            projected["observationIssue"]["reasonCode"],
            "ai-provider-unavailable"
        );

        // 2. vision_locate + independent observation_issue
        let locate_response = GetLocalAppScenarioJobResponse {
            job: Some(base_job(ScenarioType::VisionLocate)),
            observation_issue: Some(issue.clone()),
            result: Some(GetJobResult::VisionLocate(VisionLocateResult {
                image_artifact_id: "img-1".into(),
                width: 800,
                height: 600,
                locations: vec![VisionLocation {
                    label: Some("cat".into()),
                    geometry: Some(crate::generated::vision_location::Geometry::Point(
                        VisionLocatePoint { x: 0.5, y: 0.25 },
                    )),
                }],
            })),
        };
        let projected = project_get_job_response(locate_response).expect("vision_locate response");
        assert_eq!(projected["visionLocate"]["imageArtifactId"], "img-1");
        assert_eq!(projected["visionLocate"]["locations"][0]["label"], "cat");
        assert_eq!(
            projected["observationIssue"]["reasonCode"],
            "ai-provider-unavailable"
        );

        // 3. document_layout + independent observation_issue
        let layout_response = GetLocalAppScenarioJobResponse {
            job: Some(base_job(ScenarioType::DocumentLayout)),
            observation_issue: Some(issue.clone()),
            result: Some(GetJobResult::DocumentLayout(DocumentLayoutResult {
                image_artifact_id: "page-1".into(),
                width: 1200,
                height: 1600,
                regions: vec![DocumentLayoutRegion {
                    role: DocumentRegionRole::Title as i32,
                    r#box: Some(VisionLocateBox {
                        x1: 0.1,
                        y1: 0.1,
                        x2: 0.8,
                        y2: 0.2,
                    }),
                    confidence: Some(0.95),
                }],
            })),
        };
        let projected =
            project_get_job_response(layout_response).expect("document_layout response");
        assert_eq!(projected["documentLayout"]["imageArtifactId"], "page-1");
        assert_eq!(
            projected["observationIssue"]["reasonCode"],
            "ai-provider-unavailable"
        );

        // 4. document_ocr + independent observation_issue
        let ocr_response = GetLocalAppScenarioJobResponse {
            job: Some(base_job(ScenarioType::DocumentOcr)),
            observation_issue: Some(issue),
            result: Some(GetJobResult::DocumentOcr(DocumentOcrResult {
                image_artifact_id: "page-2".into(),
                width: 1200,
                height: 1600,
                words: vec![DocumentOcrWord {
                    text: "Nimi".into(),
                    r#box: Some(VisionLocateBox {
                        x1: 0.1,
                        y1: 0.1,
                        x2: 0.3,
                        y2: 0.2,
                    }),
                    quad: None,
                    block_index: 0,
                    line_index: 0,
                    confidence: Some(0.99),
                }],
            })),
        };
        let projected = project_get_job_response(ocr_response).expect("document_ocr response");
        assert_eq!(projected["documentOcr"]["words"][0]["text"], "Nimi");
        assert_eq!(
            projected["observationIssue"]["reasonCode"],
            "ai-provider-unavailable"
        );

        // Fail-closed: completed voice_create missing oneof result is rejected.
        let missing_voice = GetLocalAppScenarioJobResponse {
            job: Some(base_job(ScenarioType::VoiceCreate)),
            observation_issue: None,
            result: None,
        };
        assert!(project_get_job_response(missing_voice).is_err());

        // Fail-closed: mismatched result variant vs job scenario_type is rejected.
        let mismatched = GetLocalAppScenarioJobResponse {
            job: Some(base_job(ScenarioType::ImageGenerate)),
            observation_issue: None,
            result: Some(GetJobResult::VisionLocate(VisionLocateResult {
                image_artifact_id: "img-1".into(),
                width: 100,
                height: 100,
                locations: vec![],
            })),
        };
        assert!(project_get_job_response(mismatched).is_err());
    }

    #[test]
    fn scenario_job_and_text_turn_failed_project_execution_diagnostic_safely() {
        use crate::generated::{
            ExecutionDiagnostic as ProtoExecutionDiagnostic, RejectionLayer,
            StreamLocalAppTextTurnEvent,
        };
        let job = LocalAppScenarioJob {
            job_id: "job-diag-1".into(),
            scenario_type: ScenarioType::ImageGenerate as i32,
            status: ScenarioJobStatus::Failed as i32,
            reason_code: crate::generated::ReasonCode::AiProviderRateLimited as i32,
            diagnostic: Some(ProtoExecutionDiagnostic {
                layer: RejectionLayer::UpstreamOrEngine as i32,
                dialect: "openai.images".into(),
                field: "inputs[2]".into(),
                upstream_status: Some(429),
                upstream_code: "rate_limit_exceeded".into(),
                upstream_message: "requests per minute exceeded".into(),
                retryable: true,
            }),
            ..Default::default()
        };
        let projected_job = project_job(job.clone()).expect("failed job with diagnostic");
        assert_eq!(
            projected_job["diagnostic"],
            json!({
                "layer": "upstream_or_engine",
                "dialect": "openai.images",
                "field": "inputs[2]",
                "upstreamStatus": 429,
                "upstreamCode": "rate_limit_exceeded",
                "upstreamMessage": "requests per minute exceeded",
                "retryable": true,
            })
        );
        assert!(projected_job.get("inputCleanup").is_none());

        let mut bad_job = job;
        bad_job.diagnostic.as_mut().unwrap().layer = RejectionLayer::Unspecified as i32;
        assert!(project_job(bad_job).is_err());

        let failed_turn = project_text_turn_event(
            StreamLocalAppTextTurnEvent {
                sequence: 1,
                trace_id: "trace-turn-diag".into(),
                payload: Some(TextTurnPayload::Failed(LocalAppTextTurnFailed {
                    reason_code: crate::generated::ReasonCode::AiProviderInternal as i32,
                    action_hint: "retry later".into(),
                    interruption: None,
                    diagnostic: Some(ProtoExecutionDiagnostic {
                        layer: RejectionLayer::WireDecode as i32,
                        dialect: "openai.responses".into(),
                        field: "output[0]".into(),
                        upstream_status: None,
                        upstream_code: "".into(),
                        upstream_message: "unexpected event payload".into(),
                        retryable: false,
                    }),
                })),
            },
            1,
            &mut 0,
        )
        .expect("failed text turn with diagnostic");
        assert_eq!(
            failed_turn["diagnostic"],
            json!({
                "layer": "wire_decode",
                "dialect": "openai.responses",
                "field": "output[0]",
                "upstreamCode": "",
                "upstreamMessage": "unexpected event payload",
                "retryable": false,
            })
        );
        assert!(failed_turn["diagnostic"].get("upstreamStatus").is_none());
    }

    #[test]
    fn voice_create_accepts_unified_artifact_id_media_inputs() {
        let spec = parse_voice_create_spec(
            json!({
                "type": "voice-create",
                "creationSource": "reference-audio",
                "inputs": [{
                    "role": "reference",
                    "mediaKind": "audio",
                    "ref": { "artifactId": "art-voice-ref-1" }
                }],
                "languageHints": ["en"],
                "preferredName": "StudioVoice",
                "text": "Reference transcript"
            })
            .as_object()
            .expect("object"),
        )
        .expect("voice-create with artifact inputs");
        assert_eq!(spec.inputs.len(), 1);
        assert_eq!(spec.inputs[0].role, MediaInputRole::Reference as i32);
        assert_eq!(spec.inputs[0].media_kind, MediaKind::Audio as i32);
        match spec.source {
            Some(VoiceCreateSource::ReferenceAudio(ref reference)) => {
                assert_eq!(reference.language_hints, vec!["en"]);
                assert_eq!(reference.preferred_name, "StudioVoice");
                assert_eq!(reference.text, "Reference transcript");
            }
            _ => panic!("expected reference audio source"),
        }

        // Retired referenceAudio / referenceAudioMime and missing/empty inputs fail closed.
        for invalid in [
            json!({
                "type": "voice-create",
                "creationSource": "reference-audio",
                "referenceAudio": { "type": "uri", "uri": "https://cdn.example.test/ref.wav" },
                "languageHints": ["en"],
                "preferredName": "StudioVoice",
                "text": "Reference transcript"
            }),
            json!({
                "type": "voice-create",
                "creationSource": "reference-audio",
                "inputs": [{
                    "role": "reference",
                    "mediaKind": "audio",
                    "ref": { "artifactId": "art-voice-ref-1" }
                }],
                "referenceAudioMime": "audio/wav",
                "languageHints": ["en"],
                "preferredName": "StudioVoice",
                "text": "Reference transcript"
            }),
            json!({
                "type": "voice-create",
                "creationSource": "reference-audio",
                "inputs": [],
                "languageHints": ["en"],
                "preferredName": "StudioVoice",
                "text": "Reference transcript"
            }),
            json!({
                "type": "voice-create",
                "creationSource": "reference-audio",
                "languageHints": ["en"],
                "preferredName": "StudioVoice",
                "text": "Reference transcript"
            }),
        ] {
            assert!(parse_job_spec(invalid).is_err());
        }
    }
}

pub(super) async fn upload_artifact_stream(
    channel: tonic::transport::Channel, mime_type: String, body: crate::LocalAppAssetWriteReceiver,
) -> Result<JsonValue, LocalAppOperationError> {
    use crate::generated::{upload_local_app_artifact_stream_request::Payload, UploadArtifactChunk,
        UploadLocalAppArtifactStreamMetadata, UploadLocalAppArtifactStreamRequest};
    use tokio_stream::{wrappers::ReceiverStream, StreamExt};
    let metadata = UploadLocalAppArtifactStreamRequest { payload: Some(Payload::Metadata(
        UploadLocalAppArtifactStreamMetadata { mime_type }
    )) };
    let mut sequence = 0;
    let stream = tokio_stream::once(metadata).chain(ReceiverStream::new(body).map(move |bytes| {
        let chunk = UploadArtifactChunk { sequence, bytes };
        sequence += 1;
        UploadLocalAppArtifactStreamRequest { payload: Some(Payload::Chunk(chunk)) }
    }));
    let result = crate::grpc_limits::runtime_ai_client(channel)
        .upload_local_app_artifact_stream(stream).await.map_err(local_app_error_from_status)?.into_inner();
    Ok(json!({ "artifactId": result.artifact_id, "sizeBytes": result.size_bytes, "mimeType": result.mime_type }))
}
