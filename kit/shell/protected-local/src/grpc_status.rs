use crate::generated::{
    AccountReasonCode, ExecutionDiagnostic as ProtoExecutionDiagnostic, ReasonCode, RejectionLayer,
};
use crate::{
    ExecutionDiagnostic, LocalAppOperationError, LocalAppReasonCode, NimiHostError,
    NimiHostErrorReasonCode,
};
use prost::Message;
use serde_json::{Map as JsonMap, Value as JsonValue};
use std::collections::{BTreeMap, HashMap};
use tonic::{Code, Status};

const ERROR_INFO_TYPE_URL: &str = "type.googleapis.com/google.rpc.ErrorInfo";
const EXECUTION_DIAGNOSTIC_TYPE_URL: &str = "type.googleapis.com/nimi.runtime.v1.ExecutionDiagnostic";
const ERROR_INFO_DOMAIN: &str = "nimi.runtime.v1";
const MAX_DIAGNOSTIC_DIALECT_BYTES: usize = 128;
const MAX_DIAGNOSTIC_FIELD_BYTES: usize = 128;
const MAX_DIAGNOSTIC_UPSTREAM_CODE_BYTES: usize = 64;
const MAX_DIAGNOSTIC_UPSTREAM_MESSAGE_BYTES: usize = 256;
pub(crate) const RUNTIME_SERVICE_ERROR_UNCLASSIFIED: &str = "runtime-service-error-unclassified";
pub(crate) const RESOURCE_EXHAUSTED: &str = "resource-exhausted";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BareGrpcStatusClass {
    Canceled,
    DeadlineExceeded,
    Unavailable,
    ResourceExhausted,
    Unclassified,
}

pub(crate) struct BareGrpcStatusClassification {
    pub(crate) class: BareGrpcStatusClass,
    pub(crate) retryable: bool,
    pub(crate) metadata: BTreeMap<String, String>,
}

// Tonic can wrap a broken pipe as Unknown. Only a local I/O cause can
// distinguish that case from a server returning the same gRPC status.
fn connection_lost(status: &Status) -> bool {
    use std::io::ErrorKind;
    if status.code() == Code::Unavailable {
        return runtime_error_info(status).is_none();
    }
    if !matches!(status.code(), Code::Unknown | Code::Internal) {
        return false;
    }
    let mut source = std::error::Error::source(status);
    while let Some(error) = source {
        if let Some(io) = error.downcast_ref::<std::io::Error>() {
            return matches!(io.kind(), ErrorKind::BrokenPipe | ErrorKind::ConnectionAborted
                | ErrorKind::ConnectionReset | ErrorKind::NotConnected | ErrorKind::UnexpectedEof);
        }
        source = error.source();
    }
    false
}

pub(crate) fn classify_bare_grpc_status(status: &Status) -> BareGrpcStatusClassification {
    match status.code() {
        Code::Cancelled => BareGrpcStatusClassification {
            class: BareGrpcStatusClass::Canceled,
            retryable: true,
            metadata: BTreeMap::new(),
        },
        Code::DeadlineExceeded => BareGrpcStatusClassification {
            class: BareGrpcStatusClass::DeadlineExceeded,
            retryable: true,
            metadata: BTreeMap::new(),
        },
        _ if connection_lost(status) => BareGrpcStatusClassification {
            class: BareGrpcStatusClass::Unavailable,
            retryable: true,
            metadata: BTreeMap::new(),
        },
        Code::ResourceExhausted => BareGrpcStatusClassification {
            class: BareGrpcStatusClass::ResourceExhausted,
            retryable: false,
            metadata: BTreeMap::new(),
        },
        _ => BareGrpcStatusClassification {
            class: BareGrpcStatusClass::Unclassified,
            retryable: false,
            metadata: unclassified_status_metadata(status),
        },
    }
}

pub(crate) fn desktop_bare_status_parts(
    status: &Status,
) -> (&'static str, bool, BTreeMap<String, String>) {
    let classified = classify_bare_grpc_status(status);
    let reason = match classified.class {
        BareGrpcStatusClass::Canceled => "runtime-request-canceled",
        BareGrpcStatusClass::DeadlineExceeded => "RUNTIME_GRPC_DEADLINE_EXCEEDED",
        BareGrpcStatusClass::Unavailable => "runtime-service-unavailable",
        BareGrpcStatusClass::ResourceExhausted => RESOURCE_EXHAUSTED,
        BareGrpcStatusClass::Unclassified => RUNTIME_SERVICE_ERROR_UNCLASSIFIED,
    };
    (reason, classified.retryable, classified.metadata)
}

pub(crate) fn runtime_status_retryable(status: &Status) -> bool {
    if let Some(info) = runtime_error_info(status) {
        if let Some(raw) = info.metadata.get("retryable").map(String::as_str) {
            if raw == "true" {
                return true;
            }
            if raw == "false" {
                return false;
            }
        }
        return status_is_retryable(status.code());
    }
    classify_bare_grpc_status(status).retryable
}

#[derive(Clone, PartialEq, Message)]
struct GoogleRpcStatus {
    #[prost(int32, tag = "1")]
    code: i32,
    #[prost(string, tag = "2")]
    message: String,
    #[prost(message, repeated, tag = "3")]
    details: Vec<prost_types::Any>,
}

#[derive(Clone, PartialEq, Message)]
struct GoogleRpcErrorInfo {
    #[prost(string, tag = "1")]
    reason: String,
    #[prost(string, tag = "2")]
    domain: String,
    #[prost(map = "string, string", tag = "3")]
    metadata: HashMap<String, String>,
}

pub(crate) fn runtime_reason(status: &Status) -> Option<String> {
    let info = runtime_error_info(status)?;
    public_runtime_reason(Some(&info)).map(str::to_owned)
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040b
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040e
// @nimi-authority: rule.nimi.desktop.bridge-ipc.r016
pub(crate) fn desktop_runtime_reason_metadata(status: &Status) -> BTreeMap<String, String> {
    let Some(info) = runtime_error_info(status) else {
        return BTreeMap::new();
    };
    if info.reason == "AI_CONTENT_FILTER_BLOCKED" {
        return public_reason_metadata(Some(&info));
    }
    if info.reason == "AI_PROVIDER_RATE_LIMITED" {
        return info
            .metadata
            .get("retry_after_seconds")
            .and_then(|value| value.parse::<u32>().ok())
            .filter(|seconds| (1..=86_400).contains(seconds))
            .map(|seconds| BTreeMap::from([("retry_after_seconds".into(), seconds.to_string())]))
            .unwrap_or_default();
    }
    if info.reason == "AI_CONNECTOR_INVALID" {
        return info.metadata.get("input_format")
            .filter(|value| value.as_str() == "mubert-customer-pair-v1")
            .map(|value| BTreeMap::from([("input_format".to_string(), value.clone())]))
            .unwrap_or_default();
    }
    if let Some(reason) = integration_reason_metadata(&info) {
        return BTreeMap::from([("integration_reason".to_string(), reason.to_string())]);
    }
    if info.reason == "APP_PACKAGE_SELECTION_INVALID" {
        return info
            .metadata
            .get("local_import_reason")
            .filter(|value| {
                matches!(
                    value.as_str(),
                    "unsupported-target"
                        | "native-verification-failed"
                        | "invalid-package"
                        | "local-file-unavailable"
                )
            })
            .map(|value| BTreeMap::from([("local_import_reason".to_string(), value.clone())]))
            .unwrap_or_default();
    }
    if info.reason != "APP_PACKAGE_POLICY_BLOCKED" {
        return BTreeMap::new();
    }
    ["policy_reason", "policy_revision"]
        .into_iter()
        .filter_map(|key| {
            let value = info.metadata.get(key)?;
            (!value.is_empty()
                && value.trim() == value
                && value.len() <= 2048
                && !value.chars().any(char::is_control))
            .then(|| (key.to_string(), value.clone()))
        })
        .collect()
}

pub(crate) fn unclassified_status_metadata(status: &Status) -> BTreeMap<String, String> {
    BTreeMap::from([(
        "grpc_status_code".to_string(),
        (status.code() as i32).to_string(),
    )])
}

fn runtime_error_info(status: &Status) -> Option<GoogleRpcErrorInfo> {
    let details = GoogleRpcStatus::decode(status.details()).ok()?;
    details.details.iter().find_map(|detail| {
        if detail.type_url != ERROR_INFO_TYPE_URL {
            return None;
        }
        let info = GoogleRpcErrorInfo::decode(detail.value.as_slice()).ok()?;
        (info.domain == ERROR_INFO_DOMAIN && !info.reason.is_empty()).then_some(info)
    })
}

fn rejection_layer_name(layer: i32) -> Option<&'static str> {
    match RejectionLayer::try_from(layer).ok()? {
        RejectionLayer::ConfigOrRouting => Some("config_or_routing"),
        RejectionLayer::CustodyOrInput => Some("custody_or_input"),
        RejectionLayer::DialectSurface => Some("dialect_surface"),
        RejectionLayer::UpstreamOrEngine => Some("upstream_or_engine"),
        RejectionLayer::WireDecode => Some("wire_decode"),
        RejectionLayer::Transport => Some("transport"),
        RejectionLayer::Unspecified => None,
    }
}

fn validate_diagnostic_text(raw: &str, max_bytes: usize) -> Option<String> {
    if raw.chars().any(char::is_control) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.len() > max_bytes {
        return None;
    }
    Some(trimmed.to_string())
}

fn validate_upstream_status(status: Option<i32>) -> Option<Option<i32>> {
    match status {
        None => Some(None),
        Some(code) if (100..=599).contains(&code) => Some(Some(code)),
        Some(_) => None,
    }
}

pub(crate) fn execution_diagnostic_from_proto(
    value: ProtoExecutionDiagnostic,
) -> Option<ExecutionDiagnostic> {
    let layer = rejection_layer_name(value.layer)?;
    let dialect = validate_diagnostic_text(&value.dialect, MAX_DIAGNOSTIC_DIALECT_BYTES)?;
    let field = validate_diagnostic_text(&value.field, MAX_DIAGNOSTIC_FIELD_BYTES)?;
    let upstream_status = validate_upstream_status(value.upstream_status)?;
    let upstream_code =
        validate_diagnostic_text(&value.upstream_code, MAX_DIAGNOSTIC_UPSTREAM_CODE_BYTES)?;
    let upstream_message = validate_diagnostic_text(
        &value.upstream_message,
        MAX_DIAGNOSTIC_UPSTREAM_MESSAGE_BYTES,
    )?;
    Some(ExecutionDiagnostic {
        layer: layer.to_string(),
        dialect,
        field,
        upstream_status,
        upstream_code,
        upstream_message,
        retryable: value.retryable,
    })
}

pub(crate) fn execution_diagnostic_from_status(status: &Status) -> Option<ExecutionDiagnostic> {
    let details = GoogleRpcStatus::decode(status.details()).ok()?;
    let mut found: Option<ExecutionDiagnostic> = None;
    for detail in &details.details {
        if detail.type_url == EXECUTION_DIAGNOSTIC_TYPE_URL {
            if found.is_some() {
                return None;
            }
            let proto_diag = ProtoExecutionDiagnostic::decode(detail.value.as_slice()).ok()?;
            found = Some(execution_diagnostic_from_proto(proto_diag)?);
        }
    }
    found
}

pub fn execution_diagnostic_to_json(diag: &ExecutionDiagnostic) -> JsonValue {
    let mut object = JsonMap::new();
    object.insert("layer".into(), JsonValue::String(diag.layer.clone()));
    object.insert("dialect".into(), JsonValue::String(diag.dialect.clone()));
    object.insert("field".into(), JsonValue::String(diag.field.clone()));
    if let Some(status) = diag.upstream_status {
        object.insert("upstreamStatus".into(), JsonValue::from(status));
    }
    object.insert(
        "upstreamCode".into(),
        JsonValue::String(diag.upstream_code.clone()),
    );
    object.insert(
        "upstreamMessage".into(),
        JsonValue::String(diag.upstream_message.clone()),
    );
    object.insert("retryable".into(), JsonValue::Bool(diag.retryable));
    JsonValue::Object(object)
}

pub(crate) fn project_execution_diagnostic_proto(
    value: ProtoExecutionDiagnostic,
) -> Result<JsonValue, LocalAppOperationError> {
    execution_diagnostic_from_proto(value)
        .map(|diag| execution_diagnostic_to_json(&diag))
        .ok_or_else(|| LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceUntrusted, false))
}

pub(crate) fn host_error_from_status(status: Status) -> NimiHostError {
    let info = runtime_error_info(&status);
    let diagnostic = execution_diagnostic_from_status(&status);
    let mapped = info
        .as_ref()
        .and_then(|value| {
            host_reason_from_runtime_reason(&value.reason).or_else(|| {
                if status.code() != Code::ResourceExhausted {
                    return None;
                }
                ReasonCode::from_str_name(&value.reason)
                    .map(|code| NimiHostErrorReasonCode::RuntimeResourceLimit(code.as_str_name()))
            })
        });
    let mut metadata = public_reason_metadata(info.as_ref());
    let (reason, retryable) = match mapped {
        Some(reason) => (reason, runtime_status_retryable(&status)),
        None => {
            let classified = classify_bare_grpc_status(&status);
            metadata.extend(classified.metadata);
            let reason = match classified.class {
                BareGrpcStatusClass::Canceled => NimiHostErrorReasonCode::RuntimeRequestCanceled,
                BareGrpcStatusClass::Unavailable => {
                    NimiHostErrorReasonCode::RuntimeServiceUnavailable
                }
                BareGrpcStatusClass::DeadlineExceeded => NimiHostErrorReasonCode::RuntimeRequestDeadlineExceeded,
                BareGrpcStatusClass::ResourceExhausted => {
                    NimiHostErrorReasonCode::ResourceExhausted
                }
                BareGrpcStatusClass::Unclassified => {
                    NimiHostErrorReasonCode::RuntimeServiceErrorUnclassified
                }
            };
            (reason, classified.retryable)
        }
    };
    NimiHostError::new(reason, retryable)
        .with_reason_metadata(metadata)
        .with_diagnostic(diagnostic)
}

pub(crate) fn local_app_error_from_status(status: Status) -> LocalAppOperationError {
    let info = runtime_error_info(&status);
    let diagnostic = execution_diagnostic_from_status(&status);
    let mapped = info
        .as_ref()
        .and_then(|value| local_app_reason_from_runtime_reason(&value.reason));
    let fallback = match status.code() {
        Code::InvalidArgument => LocalAppReasonCode::InvalidPayload,
        Code::Unauthenticated => LocalAppReasonCode::RuntimeUnauthenticated,
        Code::PermissionDenied => LocalAppReasonCode::RuntimeAccessDenied,
        Code::NotFound => LocalAppReasonCode::NotFound,
        Code::ResourceExhausted => LocalAppReasonCode::ResourceExhausted,
        Code::Cancelled => LocalAppReasonCode::Canceled,
        Code::DeadlineExceeded => LocalAppReasonCode::Timeout,
        _ if connection_lost(&status) => LocalAppReasonCode::RuntimeServiceUnavailable,
        _ => LocalAppReasonCode::RuntimeServiceErrorUnclassified,
    };
    let unclassified =
        mapped.is_none() && fallback == LocalAppReasonCode::RuntimeServiceErrorUnclassified;
    let retryable = (mapped.is_some() || status.code() != Code::ResourceExhausted)
        && runtime_status_retryable(&status);
    let reason = match (status.code(), mapped) {
        (Code::Cancelled, Some(LocalAppReasonCode::ActionExecuted)) => LocalAppReasonCode::Canceled,
        (_, reason) => reason.unwrap_or(fallback),
    };
    let mut metadata = public_reason_metadata(info.as_ref());
    if unclassified {
        metadata.extend(unclassified_status_metadata(&status));
    }
    LocalAppOperationError::new(reason, retryable)
        .with_runtime_reason(public_runtime_reason(info.as_ref()))
        .with_reason_metadata(metadata)
        .with_diagnostic(diagnostic)
}

fn public_runtime_reason(info: Option<&GoogleRpcErrorInfo>) -> Option<&'static str> {
    let reason = ReasonCode::from_str_name(&info?.reason)?;
    match reason {
        ReasonCode::Unspecified | ReasonCode::ActionExecuted => None,
        _ => Some(reason.as_str_name()),
    }
}

// @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
/// Runtime can enforce an immediate call's deadline by resetting the stream.
/// Preserve a known disposition or charge warning even if it arrives late.
pub(crate) fn local_app_execute_error_from_status(
    status: Status,
    deadline_elapsed: bool,
) -> LocalAppOperationError {
    let info = runtime_error_info(&status);
    let typed = info.as_ref().and_then(|info| local_app_reason_from_runtime_reason(&info.reason));
    if typed.is_some() && (typed != Some(LocalAppReasonCode::AiProviderTimeout)
        || public_reason_metadata(info.as_ref()).contains_key("action_hint")) {
        return local_app_error_from_status(status);
    }
    let deadline_code = matches!(status.code(), Code::Cancelled | Code::DeadlineExceeded);
    if (status.code() == Code::DeadlineExceeded && typed.is_none()) || (deadline_code && deadline_elapsed) {
        return LocalAppOperationError::new(LocalAppReasonCode::Timeout, true)
            .with_runtime_reason(public_runtime_reason(info.as_ref()));
    }
    local_app_error_from_status(status)
}

pub(crate) fn local_app_realm_reason_from_response(
    reason_code: i32,
    account_reason_code: i32,
) -> Option<LocalAppReasonCode> {
    let reason = ReasonCode::try_from(reason_code).ok()?;
    let account_reason = AccountReasonCode::try_from(account_reason_code).ok()?;
    Some(match reason {
        ReasonCode::LocalAppOperationUnavailable | ReasonCode::LocalAppOperationUnsupported => {
            LocalAppReasonCode::CapabilityUnavailable
        }
        ReasonCode::ProtocolEnvelopeInvalid | ReasonCode::RealmRequestRejected => {
            LocalAppReasonCode::InvalidInput
        }
        ReasonCode::AppMessagePayloadTooLarge => LocalAppReasonCode::RequestTooLarge,
        ReasonCode::AuthTokenInvalid
        | ReasonCode::ProtectedLocalBootEpochMismatch
        | ReasonCode::LocalAppProcessMismatch
        | ReasonCode::LocalAppSessionRevoked
        | ReasonCode::LocalAppAccountChanged
        | ReasonCode::LocalAppSnapshotUnavailable => LocalAppReasonCode::SessionInvalid,
        ReasonCode::PrincipalUnauthorized
        | ReasonCode::AppScopeForbidden
        | ReasonCode::LocalAppAccessDenied => LocalAppReasonCode::PersonaAccessDenied,
        ReasonCode::LocalAppOwnerUnavailable => LocalAppReasonCode::OwnerAuthorityMissing,
        ReasonCode::RealmNotFound => LocalAppReasonCode::NotFound,
        ReasonCode::RealmConflict => LocalAppReasonCode::ContentConflict,
        ReasonCode::RealmRateLimited => LocalAppReasonCode::RateLimited,
        ReasonCode::RealmContractInvalid
            if account_reason == AccountReasonCode::BrokerResponseTooLarge =>
        {
            LocalAppReasonCode::ResponseTooLarge
        }
        ReasonCode::RealmContractInvalid => LocalAppReasonCode::ContractInvalid,
        ReasonCode::RealmUnavailable => LocalAppReasonCode::RealmUnavailable,
        ReasonCode::RealmOperationFailed => LocalAppReasonCode::UpstreamFailed,
        _ => return None,
    })
}

fn local_app_reason_from_runtime_reason(value: &str) -> Option<LocalAppReasonCode> {
    Some(match value {
        "ACTION_EXECUTED" => LocalAppReasonCode::ActionExecuted,
        "PROTECTED_LOCAL_BOOT_EPOCH_MISMATCH" => LocalAppReasonCode::RuntimeRestarted,
        "PROTECTED_LOCAL_RUNTIME_PRINCIPAL_REQUIRED"
        | "PROTECTED_ORIGIN_ROLE_MISMATCH"
        | "LOCAL_APP_LAUNCH_LEASE_REQUIRED"
        | "LOCAL_APP_LAUNCH_LEASE_MISMATCH"
        | "LOCAL_APP_LAUNCH_LEASE_REPLAY" => LocalAppReasonCode::RuntimeUnauthenticated,
        "LOCAL_APP_PROCESS_MISMATCH" => LocalAppReasonCode::ProcessReplaced,
        "LOCAL_APP_ACCOUNT_CHANGED" => LocalAppReasonCode::AccountChanged,
        "REALM_CONFLICT" => LocalAppReasonCode::ContentConflict,
        "REALM_CONTRACT_INVALID" => LocalAppReasonCode::ContractInvalid,
        "REALM_UNAVAILABLE" => LocalAppReasonCode::RealmUnavailable,
        "LOCAL_APP_SESSION_REVOKED" => LocalAppReasonCode::Revoked,
        "LOCAL_APP_OPERATION_UNAVAILABLE" => LocalAppReasonCode::OperationUnavailable,
        "LOCAL_APP_SNAPSHOT_UNAVAILABLE" => LocalAppReasonCode::SnapshotUnavailable,
        "LOCAL_APP_ACCESS_DENIED" | "APP_SCOPE_FORBIDDEN" => LocalAppReasonCode::AccessDenied,
        "LOCAL_APP_OPERATION_UNSUPPORTED" => LocalAppReasonCode::OperationUnsupported,
        "LOCAL_APP_OWNER_UNAVAILABLE" => LocalAppReasonCode::OwnerUnavailable,
        "CURRENT_USER_DISPLAY_UNAVAILABLE" => LocalAppReasonCode::CurrentUserDisplayUnavailable,
        "LOCAL_APP_PRESENCE_EXPIRED" => LocalAppReasonCode::PresenceExpired,
        "AGENT_BUSY" => LocalAppReasonCode::AgentBusy,
        "AGENT_TURN_NOT_ACTIVE" => LocalAppReasonCode::AgentTurnNotActive,
        "AGENT_SESSION_NOT_FOUND" => LocalAppReasonCode::AgentSessionNotFound,
        "AGENT_SESSION_CONFLICT" => LocalAppReasonCode::AgentSessionConflict,
        "AGENT_SESSION_LEDGER_INVALID" => LocalAppReasonCode::AgentSessionLedgerInvalid,
        "AGENT_SESSION_MEMORY_INVALIDATED" => LocalAppReasonCode::AgentSessionMemoryInvalidated,
        "AGENT_BODY_LEASE_CONFLICT" => LocalAppReasonCode::AgentBodyLeaseConflict,
        "AI_MODEL_NOT_FOUND" => LocalAppReasonCode::AiModelNotFound,
        "AI_MODEL_NOT_READY" => LocalAppReasonCode::AiModelNotReady,
        "AI_PROVIDER_UNAVAILABLE" => LocalAppReasonCode::AiProviderUnavailable,
        "AI_ROUTE_UNSUPPORTED" => LocalAppReasonCode::AiRouteUnsupported,
        "AI_ROUTE_FALLBACK_DENIED" => LocalAppReasonCode::AiRouteFallbackDenied,
        "AI_INPUT_INVALID" => LocalAppReasonCode::AiInputInvalid,
        "AI_MODALITY_NOT_SUPPORTED" => LocalAppReasonCode::AiModalityNotSupported,
        "AI_INPUT_LIMIT_EXCEEDED" => LocalAppReasonCode::AiInputLimitExceeded,
        "AI_MEDIA_IDEMPOTENCY_CONFLICT" => LocalAppReasonCode::AiMediaIdempotencyConflict,
        "AI_MUSIC_RECOVERY_CAPACITY_EXCEEDED" => {
            LocalAppReasonCode::AiMusicRecoveryCapacityExceeded
        }
        "AI_OUTPUT_INVALID" => LocalAppReasonCode::AiOutputInvalid,
        "AI_STREAM_BROKEN" => LocalAppReasonCode::AiStreamBroken,
        "AI_TEXT_BEHAVIOR_UNSUPPORTED" => LocalAppReasonCode::AiTextBehaviorUnsupported,
        "AI_TEXT_BEHAVIOR_AMBIGUOUS" => LocalAppReasonCode::AiTextBehaviorAmbiguous,
        "AI_TEXT_OUTPUT_INCOMPLETE" => LocalAppReasonCode::AiTextOutputIncomplete,
        "AI_TOOL_CALL_INVALID" => LocalAppReasonCode::AiToolCallInvalid,
        "AI_REASONING_CONTINUITY_INVALID" => LocalAppReasonCode::AiReasoningContinuityInvalid,
        "AI_EXECUTION_INTERRUPTED" => LocalAppReasonCode::AiExecutionInterrupted,
        "AI_CONTENT_FILTER_BLOCKED" => LocalAppReasonCode::AiContentFilterBlocked,
        "AI_LOCAL_MODEL_UNAVAILABLE" => LocalAppReasonCode::AiLocalModelUnavailable,
        "AI_LOCAL_MODEL_PROFILE_MISSING" => LocalAppReasonCode::AiLocalModelProfileMissing,
        "AI_LOCAL_SERVICE_UNAVAILABLE" => LocalAppReasonCode::AiLocalServiceUnavailable,
        "AI_LOCAL_DRIVER_UNAVAILABLE" => LocalAppReasonCode::AiLocalDriverUnavailable,
        "AI_LOCAL_ASSET_INCOMPATIBLE" => LocalAppReasonCode::AiLocalAssetIncompatible,
        "AI_LOCAL_ASSET_SLOT_MISSING" => LocalAppReasonCode::AiLocalAssetSlotMissing,
        "AI_LOCAL_SELECTION_NOT_FOUND" => LocalAppReasonCode::AiLocalSelectionNotFound,
        "AI_LOCAL_CAPABILITY_MISMATCH" => LocalAppReasonCode::AiLocalCapabilityMismatch,
        "AI_LOCAL_CONFIGURATION_NOT_CONFIGURED" => {
            LocalAppReasonCode::AiLocalConfigurationNotConfigured
        }
        "AI_PROVIDER_AUTH_FAILED" => LocalAppReasonCode::AiProviderAuthFailed,
        "AI_PROVIDER_ENDPOINT_FORBIDDEN" => LocalAppReasonCode::AiProviderEndpointForbidden,
        "AI_PROVIDER_INTERNAL" => LocalAppReasonCode::AiProviderInternal,
        "AI_PROVIDER_RATE_LIMITED" => LocalAppReasonCode::AiProviderRateLimited,
        "AI_AUDIO_INPUT_TOO_LARGE" => LocalAppReasonCode::AiAudioInputTooLarge,
        "AI_JOB_CAPACITY_EXCEEDED" => LocalAppReasonCode::AiJobCapacityExceeded,
        "AI_PROVIDER_TIMEOUT" => LocalAppReasonCode::AiProviderTimeout,
        "AI_REALTIME_SESSION_NOT_FOUND" => LocalAppReasonCode::AiRealtimeSessionNotFound,
        "AI_REALTIME_SESSION_CLOSED" => LocalAppReasonCode::AiRealtimeSessionClosed,
        "AI_MEDIA_SPEC_INVALID" => LocalAppReasonCode::AiMediaSpecInvalid,
        "AI_MEDIA_OPTION_UNSUPPORTED" => LocalAppReasonCode::AiMediaOptionUnsupported,
        "AI_MEDIA_STORAGE_NOT_CONFIGURED" => LocalAppReasonCode::AiMediaStorageNotConfigured,
        "AI_MEDIA_STORAGE_AUTH_FAILED" => LocalAppReasonCode::AiMediaStorageAuthFailed,
        "AI_MEDIA_STORAGE_UNAVAILABLE" => LocalAppReasonCode::AiMediaStorageUnavailable,
        "AI_MEDIA_STORAGE_OPTION_UNSUPPORTED" => LocalAppReasonCode::AiMediaStorageOptionUnsupported,
        "AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED" => LocalAppReasonCode::AiMediaStorageCleanupUnconfirmed,
        "AI_MEDIA_JOB_NOT_FOUND" => LocalAppReasonCode::AiMediaJobNotFound,
        "AI_MEDIA_JOB_NOT_CANCELLABLE" => LocalAppReasonCode::AiMediaJobNotCancellable,
        "AI_FACE_REFERENCE_MISSING" => LocalAppReasonCode::AiFaceReferenceMissing,
        "AI_FACE_REFERENCE_AMBIGUOUS" => LocalAppReasonCode::AiFaceReferenceAmbiguous,
        "AI_FACE_TARGET_MISSING" => LocalAppReasonCode::AiFaceTargetMissing,
        "AI_FACE_TARGET_AMBIGUOUS" => LocalAppReasonCode::AiFaceTargetAmbiguous,
        "AI_VIDEO_DECODE_FAILED" => LocalAppReasonCode::AiVideoDecodeFailed,
        "AI_VIDEO_ENCODE_FAILED" => LocalAppReasonCode::AiVideoEncodeFailed,
        "AI_VIDEO_SESSION_OVERLOADED" => LocalAppReasonCode::AiVideoSessionOverloaded,
        "AI_VIDEO_SESSION_GENERATION_INVALID" => {
            LocalAppReasonCode::AiVideoSessionGenerationInvalid
        }
        "AI_MEDIA_CODEC_UNAVAILABLE" => LocalAppReasonCode::AiMediaCodecUnavailable,
        "AI_LOCAL_EXECUTION_LOAD_FAILED" => LocalAppReasonCode::AiLocalExecutionLoadFailed,
        "AI_LOCAL_EXECUTION_INFERENCE_FAILED" => {
            LocalAppReasonCode::AiLocalExecutionInferenceFailed
        }
        "AI_LOCAL_EXECUTION_CANCELED" => LocalAppReasonCode::AiLocalExecutionCanceled,
        "AI_LOCAL_EXECUTION_PROCESS_CRASHED" => LocalAppReasonCode::AiLocalExecutionProcessCrashed,
        "AI_LOCAL_EXECUTION_CONTENT_MISMATCH" => {
            LocalAppReasonCode::AiLocalExecutionContentMismatch
        }
        "AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH" => {
            LocalAppReasonCode::AiLoadoutModelAssetContentMismatch
        }
        "AI_LOCAL_EXECUTION_OUT_OF_MEMORY" => LocalAppReasonCode::AiLocalExecutionOutOfMemory,
        "AI_VOICE_INPUT_INVALID" => LocalAppReasonCode::AiVoiceInputInvalid,
        "AI_VOICE_WORKFLOW_UNSUPPORTED" => LocalAppReasonCode::AiVoiceWorkflowUnsupported,
        "AI_VOICE_ASSET_NOT_FOUND" => LocalAppReasonCode::AiVoiceAssetNotFound,
        "AI_VOICE_ASSET_EXPIRED" => LocalAppReasonCode::AiVoiceAssetExpired,
        "AI_VOICE_ASSET_SCOPE_FORBIDDEN" => LocalAppReasonCode::AiVoiceAssetScopeForbidden,
        "AI_VOICE_TARGET_MODEL_MISMATCH" => LocalAppReasonCode::AiVoiceTargetModelMismatch,
        "AI_CONFIG_INVALID" | "AGENT_AI_CONFIG_INVALID"
        | "AGENT_AI_CONFIG_TARGET_INVALID" | "AGENT_AI_CONFIG_CAPABILITY_MISMATCH"
        | "AGENT_AI_CONFIG_MODEL_TARGET_MISMATCH" => LocalAppReasonCode::AiConfigInvalid,
        "AGENT_AI_CONFIG_TARGET_REQUIRED" => LocalAppReasonCode::AiConfigNotFound,
        "AGENT_AI_CONFIG_TARGET_UNAVAILABLE" => LocalAppReasonCode::AiModelNotReady,
        "AI_CONFIG_REVISION_CONFLICT" | "AGENT_AI_CONFIG_REVISION_CONFLICT" => {
            LocalAppReasonCode::AiConfigRevisionConflict
        }
        "CAPABILITY_CATALOG_MISMATCH" => LocalAppReasonCode::CapabilityCatalogMismatch,
        "AI_CONFIG_NOT_FOUND" => LocalAppReasonCode::AiConfigNotFound,
        "AI_CONNECTOR_NOT_FOUND" => LocalAppReasonCode::AiConnectorNotFound,
        "AI_CONNECTOR_DISABLED" => LocalAppReasonCode::AiConnectorDisabled,
        "AI_CONNECTOR_CREDENTIAL_MISSING" => LocalAppReasonCode::AiConnectorCredentialMissing,
        "AI_REMOTE_MODEL_CATALOG_STALE" => LocalAppReasonCode::AiRemoteModelCatalogStale,
        "AI_CONFIG_PERSISTENCE_UNAVAILABLE" => LocalAppReasonCode::AiConfigPersistenceUnavailable,
        "AGENT_AUTONOMY_REVISION_CONFLICT" => LocalAppReasonCode::AgentAutonomyRevisionConflict,
        "AGENT_PRESENTATION_REVISION_CONFLICT" => {
            LocalAppReasonCode::AgentPresentationRevisionConflict
        }
        "AGENT_PRESENTATION_ASSET_TYPE_INVALID" => {
            LocalAppReasonCode::AgentPresentationAssetTypeInvalid
        }
        "AGENT_PRESENTATION_ASSET_TOO_LARGE" => LocalAppReasonCode::AgentPresentationAssetTooLarge,
        "AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID" => {
            LocalAppReasonCode::AgentPresentationAssetStructureInvalid
        }
        "AGENT_PRESENTATION_ASSET_DEPENDENCY_MISSING" => {
            LocalAppReasonCode::AgentPresentationAssetDependencyMissing
        }
        "AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH" => {
            LocalAppReasonCode::AgentPresentationAssetIntegrityMismatch
        }
        "AGENT_PRESENTATION_BACKEND_INCOMPATIBLE" => {
            LocalAppReasonCode::AgentPresentationBackendIncompatible
        }
        "AGENT_PRESENTATION_ASSET_NOT_VALIDATED" => {
            LocalAppReasonCode::AgentPresentationAssetNotValidated
        }
        "PROTOCOL_ENVELOPE_INVALID" => LocalAppReasonCode::InvalidPayload,
        "APP_STORAGE_PATH_INVALID" => LocalAppReasonCode::InvalidPath,
        "APP_STORAGE_ENTRY_ALREADY_EXISTS" => LocalAppReasonCode::AlreadyExists,
        "APP_STORAGE_OBJECT_TOO_LARGE" => LocalAppReasonCode::ObjectTooLarge,
        "APP_STORAGE_RANGE_INVALID" => LocalAppReasonCode::InvalidRange,
        "APP_STORAGE_CURSOR_INVALID" => LocalAppReasonCode::InvalidCursor,
        "APP_STORAGE_INTEGRITY_FAILURE" => LocalAppReasonCode::IntegrityFailure,
        "ARTIFACT_READ_FAILED" => LocalAppReasonCode::ArtifactReadFailed,
        "ARTIFACT_CONTENT_INVALID" | "ARTIFACT_UPLOAD_CONTENT_MISMATCH" => LocalAppReasonCode::ArtifactContentInvalid,
        "ARTIFACT_INVALID_INPUT" | "AI_ARTIFACT_UPLOAD_INVALID" => LocalAppReasonCode::InvalidPayload,
        "ARTIFACT_FORBIDDEN" => LocalAppReasonCode::RuntimeAccessDenied,
        "EXTERNAL_EXECUTOR_NOT_FOUND" => LocalAppReasonCode::ExternalExecutorNotFound,
        "EXTERNAL_EXECUTOR_DISABLED" => LocalAppReasonCode::ExternalExecutorDisabled,
        "EXTERNAL_EXECUTOR_INVALID" => LocalAppReasonCode::ExternalExecutorInvalid,
        "EXTERNAL_EXECUTOR_CREDENTIAL_MISSING" => LocalAppReasonCode::ExternalExecutorCredentialMissing,
        "EXTERNAL_EXECUTOR_LIMIT_EXCEEDED" => LocalAppReasonCode::ExternalExecutorLimitExceeded,
        "APP_STORAGE_ARTIFACT_UNAVAILABLE" => LocalAppReasonCode::ArtifactUnavailable,
        "ARTIFACT_MIME_MISMATCH" | "ARTIFACT_UPLOAD_MIME_UNSUPPORTED" => LocalAppReasonCode::ArtifactMimeMismatch,
        "OPERATION_CANCELED" | "CANCELED" => LocalAppReasonCode::Canceled,
        "APP_STORAGE_ENTRY_NOT_FOUND" | "ARTIFACT_NOT_FOUND" => LocalAppReasonCode::NotFound,
        "APP_ACTIVITY_INPUT_INVALID" => LocalAppReasonCode::InvalidPayload,
        "APP_STORAGE_CONTENT_CONFLICT" => LocalAppReasonCode::ContentConflict,
        "APP_ACTIVITY_REVISION_CONFLICT" => LocalAppReasonCode::ContentConflict,
        "AGENT_CONVERSATION_CONTEXT_REVISION_CONFLICT" => {
            LocalAppReasonCode::AgentConversationContextRevisionConflict
        }
        "AGENT_LIFE_SPACE_REVISION_CONFLICT" => LocalAppReasonCode::AgentLifeSpaceRevisionConflict,
        "APP_ACTIVITY_NOT_FOUND"
        | "APP_ACTIVITY_AGENT_UNAVAILABLE"
        | "APP_ACTIVITY_OPEN_REQUEST_UNAVAILABLE" => LocalAppReasonCode::NotFound,
        "APP_ACTIVITY_TOO_LARGE" => LocalAppReasonCode::ObjectTooLarge,
        "APP_ACTIVITY_PAGE_TOKEN_INVALID" | "APP_ACTIVITY_CURSOR_EXPIRED" => {
            LocalAppReasonCode::InvalidCursor
        }
        "APP_ACTIVITY_UNAVAILABLE" | "APP_STORAGE_UNAVAILABLE" => LocalAppReasonCode::UpstreamFailed,
        "APP_STORAGE_QUOTA_EXCEEDED" | "RESOURCE_EXHAUSTED" | "ARTIFACT_TOO_LARGE"
        | "ARTIFACT_UPLOAD_TOO_LARGE" | "AI_ARTIFACT_UPLOAD_TOO_LARGE" => {
            LocalAppReasonCode::ResourceExhausted
        }
        "PROTECTED_LOCAL_TRANSPORT_UNSUPPORTED"
        | "PROTECTED_LOCAL_LEDGER_UNAVAILABLE" => LocalAppReasonCode::RuntimeServiceUnavailable,
        "LOCAL_APP_RECORD_NOT_FOUND"
        | "LOCAL_APP_RECORD_TOMBSTONED"
        | "LOCAL_APP_PROVENANCE_UNAVAILABLE"
        | "LOCAL_APP_PRESENCE_REQUIRED"
        | "LOCAL_APP_DEVELOPER_MODE_DISABLED"
        | "PRINCIPAL_UNAUTHORIZED" => LocalAppReasonCode::RuntimeAccessDenied,
        _ => return None,
    })
}

fn host_reason_from_runtime_reason(value: &str) -> Option<NimiHostErrorReasonCode> {
    Some(match value {
        "PRINCIPAL_UNAUTHORIZED" | "AUTH_TOKEN_INVALID" => {
            NimiHostErrorReasonCode::PrincipalUnauthorized
        }
        "PROTECTED_LOCAL_BOOT_EPOCH_MISMATCH" => NimiHostErrorReasonCode::RuntimeRestarted,
        "DESKTOP_CONTROL_TRANSPORT_REQUIRED" | "DESKTOP_EXECUTABLE_TRUST_FAILED"
        | "DESKTOP_PROCESS_VERIFICATION_UNAVAILABLE" | "PROTECTED_ORIGIN_ROLE_MISMATCH"
        | "PROTECTED_LOCAL_RUNTIME_PRINCIPAL_REQUIRED" | "PROTECTED_LOCAL_LEDGER_ROLLBACK_DETECTED" => {
            NimiHostErrorReasonCode::RuntimeServiceUntrusted
        }
        "RUNTIME_STORED_DATA_UNSUPPORTED" => NimiHostErrorReasonCode::RuntimeStoredDataUnsupported,
        "LOCAL_APP_RECORD_NOT_FOUND"
        | "LOCAL_APP_RECORD_TOMBSTONED"
        | "LOCAL_APP_PROVENANCE_UNAVAILABLE" => {
            NimiHostErrorReasonCode::LocalDevelopmentProjectChanged
        }
        "LOCAL_APP_ACCOUNT_CHANGED" => NimiHostErrorReasonCode::AccountChanged,
        "LOCAL_APP_LAUNCH_LEASE_REQUIRED"
        | "LOCAL_APP_LAUNCH_LEASE_MISMATCH"
        | "LOCAL_APP_LAUNCH_LEASE_REPLAY"
        | "LOCAL_APP_PROCESS_MISMATCH" => {
            NimiHostErrorReasonCode::LocalDevelopmentSupervisorRequired
        }
        "LOCAL_APP_SESSION_REVOKED" => NimiHostErrorReasonCode::LocalDevelopmentSessionRevoked,
        "LOCAL_APP_PRESENCE_REQUIRED" => NimiHostErrorReasonCode::LocalAppPresenceRequired,
        "LOCAL_APP_PRESENCE_EXPIRED" => NimiHostErrorReasonCode::LocalAppPresenceExpired,
        "LOCAL_APP_DEVELOPER_MODE_DISABLED" => {
            NimiHostErrorReasonCode::LocalAppDeveloperModeDisabled
        }
        "LOCAL_APP_OPERATION_UNAVAILABLE" => NimiHostErrorReasonCode::LocalAppOperationUnavailable,
        "AI_VOICE_TARGET_MODEL_MISMATCH" => NimiHostErrorReasonCode::AiVoiceTargetModelMismatch,
        "AGENT_AI_CONFIG_REVISION_CONFLICT" => {
            NimiHostErrorReasonCode::AgentAiConfigRevisionConflict
        }
        "AGENT_AI_CONFIG_INVALID" => NimiHostErrorReasonCode::AgentAiConfigInvalid,
        "AGENT_AI_CONFIG_TARGET_REQUIRED" => NimiHostErrorReasonCode::AgentAiConfigTargetRequired,
        "AGENT_AI_CONFIG_TARGET_INVALID" => NimiHostErrorReasonCode::AgentAiConfigTargetInvalid,
        "AGENT_AI_CONFIG_TARGET_UNAVAILABLE" => {
            NimiHostErrorReasonCode::AgentAiConfigTargetUnavailable
        }
        "AGENT_AI_CONFIG_CAPABILITY_MISMATCH" => {
            NimiHostErrorReasonCode::AgentAiConfigCapabilityMismatch
        }
        "AGENT_AI_CONFIG_MODEL_TARGET_MISMATCH" => {
            NimiHostErrorReasonCode::AgentAiConfigModelTargetMismatch
        }
        "AGENT_CONVERSATION_CONTEXT_REVISION_CONFLICT" => {
            NimiHostErrorReasonCode::AgentConversationContextRevisionConflict
        }
        "AGENT_LIFE_SPACE_REVISION_CONFLICT" => NimiHostErrorReasonCode::AgentLifeSpaceRevisionConflict,
        "AGENT_AUTONOMY_REVISION_CONFLICT" => {
            NimiHostErrorReasonCode::AgentAutonomyRevisionConflict
        }
        "AGENT_PRESENTATION_REVISION_CONFLICT" => {
            NimiHostErrorReasonCode::AgentPresentationRevisionConflict
        }
        "PROTECTED_LOCAL_TRANSPORT_UNSUPPORTED" | "PROTECTED_LOCAL_LEDGER_UNAVAILABLE" => {
            NimiHostErrorReasonCode::RuntimeServiceUnavailable
        }
        _ => return None,
    })
}

fn public_reason_metadata(info: Option<&GoogleRpcErrorInfo>) -> BTreeMap<String, String> {
    const PUBLIC_KEYS: [&str; 3] = [
        "diagnostic_stage",
        "local_development_reason_code",
        "capability",
    ];
    let mut metadata = BTreeMap::new();
    if let Some(info) = info {
        // @nimi-authority: rule.nimi.runtime.ai-provider.content-refusal-presentation
        // Only owner constants are public. This does not certify that a whole
        // multi-call user operation had no earlier model dispatch.
        if info.reason == "AI_CONTENT_FILTER_BLOCKED" {
            if info.domain != ERROR_INFO_DOMAIN {
                return metadata;
            }
            let rule = info.metadata.get("rule_id").map(String::as_str);
            let stage = info.metadata.get("failure_stage").map(String::as_str);
            if matches!(rule, Some("pem-private-key" | "github-classic-pat"))
                && matches!(stage, Some("input" | "output"))
            {
                metadata.insert("rule_id".to_string(), rule.unwrap().to_string());
                metadata.insert("failure_stage".to_string(), stage.unwrap().to_string());
                if let Some(part) = info.metadata.get("content_part") {
                    if matches!(
                        part.as_str(),
                        "system"
                            | "message"
                            | "message_part"
                            | "history"
                            | "tool_name"
                            | "tool_arguments"
                            | "tool_result"
                            | "tool_definition"
                            | "tool_schema"
                            | "text_options"
                            | "response_schema"
                            | "text"
                            | "text_item"
                    ) {
                        metadata.insert("content_part".to_string(), part.clone());
                    }
                }
            }
            return metadata;
        }
        if let Some(hint) = info.metadata.get("action_hint") {
            if info.domain == ERROR_INFO_DOMAIN && matches!(
                (info.reason.as_str(), hint.as_str()),
                ("AI_CONFIG_INVALID", "configure_azure_model_deployment" | "configure_bedrock_model_invocation")
                    | ("AI_PROVIDER_RATE_LIMITED", "replenish_provider_balance_or_adjust_quota")
                    | ("AI_TEXT_OUTPUT_INCOMPLETE", "review_text_output_budget")
                    | (
                        "AI_STREAM_BROKEN" | "AI_PROVIDER_TIMEOUT" | "AI_PROVIDER_UNAVAILABLE",
                        "confirm_outcome_and_charges_before_new_request",
                    )
            ) {
                metadata.insert("action_hint".into(), hint.clone());
            }
        }
        if let Some(reason) = integration_reason_metadata(info) {
            metadata.insert("integration_reason".to_string(), reason.to_string());
        }
        for key in PUBLIC_KEYS {
            if let Some(value) = info.metadata.get(key) {
                let normalized = value.trim();
                if !normalized.is_empty()
                    && normalized == value
                    && normalized.len() <= 2048
                    && !normalized.chars().any(char::is_control)
                {
                    metadata.insert(key.to_string(), normalized.to_string());
                }
            }
        }
    }
    metadata
}

fn status_is_retryable(code: Code) -> bool {
    matches!(
        code,
        Code::Unavailable | Code::DeadlineExceeded | Code::Cancelled | Code::ResourceExhausted
    )
}

// @nimi-authority: rule.nimi.runtime.integration.fixed-operations
// @nimi-authority: rule.nimi.runtime.protected-session.r018
fn integration_reason_metadata(info: &GoogleRpcErrorInfo) -> Option<&str> {
    if info.domain != ERROR_INFO_DOMAIN
        || !matches!(
            info.reason.as_str(),
            "LOCAL_APP_OPERATION_UNAVAILABLE" | "LOCAL_APP_OWNER_UNAVAILABLE"
        )
    {
        return None;
    }
    let value = info.metadata.get("integration_reason")?;
    matches!(
        value.as_str(),
        "INTEGRATION_ACCESS_DENIED"
            | "INTEGRATION_ADAPTER_NOT_READY"
            | "INTEGRATION_ADAPTER_UNSUPPORTED"
            | "INTEGRATION_AUDIT_UNAVAILABLE"
            | "INTEGRATION_CALL_LIMIT"
            | "INTEGRATION_CALL_NOT_FOUND"
            | "INTEGRATION_CALL_RECORD_UNAVAILABLE"
            | "INTEGRATION_CANCELED"
            | "INTEGRATION_COMPLETION_NOT_ACCEPTED"
            | "INTEGRATION_CONFIGURATION_CHANGED"
            | "INTEGRATION_CONFIGURATION_INVALID"
            | "INTEGRATION_CONSUMER_NOT_FOUND"
            | "INTEGRATION_CREDENTIAL_EXPIRED"
            | "INTEGRATION_ERROR_BOUNDS"
            | "INTEGRATION_EXECUTOR_FAILED"
            | "INTEGRATION_FEISHU_IDENTITY_INVALID"
            | "INTEGRATION_FEISHU_PROVIDER_REJECTED"
            | "INTEGRATION_FEISHU_REGISTRATION_DENIED"
            | "INTEGRATION_FEISHU_REGISTRATION_INVALID"
            | "INTEGRATION_FEISHU_REGISTRATION_REJECTED"
            | "INTEGRATION_FEISHU_REQUEST_FAILED"
            | "INTEGRATION_FEISHU_SETUP_REQUIRED"
            | "INTEGRATION_IDENTITY_ALREADY_CONNECTED"
            | "INTEGRATION_IDENTITY_UNVERIFIED"
            | "INTEGRATION_INPUT_INVALID"
            | "INTEGRATION_JSON_INVALID"
            | "INTEGRATION_MANAGEMENT_DENIED"
            | "INTEGRATION_MEDIA_INTEGRITY_INVALID"
            | "INTEGRATION_MEDIA_INVALID"
            | "INTEGRATION_MEDIA_UNAVAILABLE"
            | "INTEGRATION_NETWORK_FAILED"
            | "INTEGRATION_ONEBOT_AUTH_REQUIRED"
            | "INTEGRATION_ONEBOT_IDENTITY_INVALID"
            | "INTEGRATION_OPERATION_INVALID"
            | "INTEGRATION_OPERATION_NOT_FOUND"
            | "INTEGRATION_OPERATIONS_BOUNDS"
            | "INTEGRATION_PAGE_LIMIT"
            | "INTEGRATION_PAYLOAD_BOUNDS"
            | "INTEGRATION_PERMISSION_INVALID"
            | "INTEGRATION_PERMISSION_NOT_FOUND"
            | "INTEGRATION_PERMISSION_REQUIRED"
            | "INTEGRATION_PERMISSION_UNAVAILABLE"
            | "INTEGRATION_PROVIDER_ALREADY_ACTIVE"
            | "INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED"
            | "INTEGRATION_PROVIDER_CONTRACT_CHANGED"
            | "INTEGRATION_PROVIDER_INPUT_INVALID"
            | "INTEGRATION_PROVIDER_NOT_FOUND"
            | "INTEGRATION_PROVIDER_TARGET"
            | "INTEGRATION_PROVIDER_UNAVAILABLE"
            | "INTEGRATION_QQ_SECRET_REQUIRED"
            | "INTEGRATION_RATE_LIMITED"
            | "INTEGRATION_RECEIVER_DRAINING"
            | "INTEGRATION_RECEIVER_UNAVAILABLE"
            | "INTEGRATION_REGISTRATIONS_UNAVAILABLE"
            | "INTEGRATION_RESULT_RECORD_UNAVAILABLE"
            | "INTEGRATION_SCHEMA_INVALID"
            | "INTEGRATION_SCHEMA_MISMATCH"
            | "INTEGRATION_SCOPE_ENDED"
            | "INTEGRATION_SETUP_EXPIRED"
            | "INTEGRATION_SETUP_LIMIT"
            | "INTEGRATION_SETUP_NOT_AWAITING_INPUT"
            | "INTEGRATION_SETUP_NOT_FOUND"
            | "INTEGRATION_SETUP_STOPPED"
            | "INTEGRATION_SUBSCRIPTION_REQUIRED"
            | "INTEGRATION_TARGET_NOT_FOUND"
            | "INTEGRATION_TARGET_UNAVAILABLE"
            | "INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED"
            | "INTEGRATION_TELEGRAM_CONFIGURATION_INVALID"
            | "INTEGRATION_TELEGRAM_VERIFICATION_REQUIRED"
            | "INTEGRATION_TELEGRAM_IDENTITY_INVALID"
            | "INTEGRATION_TELEGRAM_WEBHOOK_CONFLICT"
            | "INTEGRATION_NEW_TARGET_REQUIRED"
            | "INTEGRATION_CREDENTIAL_UNAVAILABLE"
            | "INTEGRATION_CUSTODY_UNAVAILABLE"
            | "INTEGRATION_PROVIDER_REJECTED"
            | "INTEGRATION_DISCOVERY_FAILED"
            | "INTEGRATION_ENDPOINT_INVALID"
            | "INTEGRATION_TIMEOUT"
            | "INTEGRATION_UNAVAILABLE"
            | "INTEGRATION_WAIT_LIMIT"
            | "INTEGRATION_WEIXIN_IDENTITY_INVALID"
            | "INTEGRATION_WEIXIN_PROVIDER_REJECTED"
            | "INTEGRATION_WEIXIN_QR_INVALID"
            | "INTEGRATION_WEIXIN_QR_REJECTED"
            | "INTEGRATION_WEIXIN_SETUP_REQUIRED"
    )
    .then_some(value.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_errors_preserve_only_the_runtime_owned_wire_reason() {
        for (reason, disposition) in [
            ("APP_STORAGE_ENTRY_NOT_FOUND", LocalAppReasonCode::NotFound),
            ("ARTIFACT_NOT_FOUND", LocalAppReasonCode::NotFound),
            ("APP_ACTIVITY_NOT_FOUND", LocalAppReasonCode::NotFound),
            ("LOCAL_APP_SESSION_REVOKED", LocalAppReasonCode::Revoked),
            ("LOCAL_APP_ACCESS_DENIED", LocalAppReasonCode::AccessDenied),
            ("AI_CONFIG_REVISION_CONFLICT", LocalAppReasonCode::AiConfigRevisionConflict),
        ] {
            let status = integration_status(ERROR_INFO_DOMAIN, reason, "ignored", Code::FailedPrecondition);
            let error = local_app_error_from_status(status);
            assert_eq!(error.reason_code(), disposition);
            assert_eq!(error.runtime_reason_code(), Some(reason));
            assert!(error.reason_metadata().is_empty());
        }
        let timeout = local_app_execute_error_from_status(
            integration_status(ERROR_INFO_DOMAIN, "AI_PROVIDER_TIMEOUT", "ignored", Code::DeadlineExceeded),
            true,
        );
        assert_eq!(timeout.reason_code(), LocalAppReasonCode::Timeout);
        assert_eq!(timeout.runtime_reason_code(), Some("AI_PROVIDER_TIMEOUT"));
        for status in [
            Status::not_found("APP_STORAGE_ENTRY_NOT_FOUND"),
            integration_status("foreign", "APP_STORAGE_ENTRY_NOT_FOUND", "ignored", Code::NotFound),
            integration_status(ERROR_INFO_DOMAIN, "UNTRUSTED_TEXT", "ignored", Code::Internal),
            integration_status(ERROR_INFO_DOMAIN, "ACTION_EXECUTED", "ignored", Code::Cancelled),
        ] {
            assert_eq!(local_app_error_from_status(status).runtime_reason_code(), None);
        }
    }

    #[test]
    fn rate_limit_window_is_bounded_desktop_metadata() {
        for (value, expected) in [
            ("601", Some("601")),
            ("86400", Some("86400")),
            ("0", None),
            ("86401", None),
            ("invalid", None),
        ] {
            let info = GoogleRpcErrorInfo {
                reason: "AI_PROVIDER_RATE_LIMITED".into(),
                domain: ERROR_INFO_DOMAIN.into(),
                metadata: HashMap::from([
                    ("retry_after_seconds".into(), value.into()),
                    ("private".into(), "upstream".into()),
                ]),
            };
            let details = GoogleRpcStatus {
                code: Code::ResourceExhausted as i32,
                message: String::new(),
                details: vec![prost_types::Any {
                    type_url: ERROR_INFO_TYPE_URL.into(),
                    value: info.encode_to_vec(),
                }],
            };
            let status = Status::with_details(Code::ResourceExhausted, "", details.encode_to_vec().into());
            let metadata = desktop_runtime_reason_metadata(&status);
            let expected_metadata = expected
                .map(|s| BTreeMap::from([("retry_after_seconds".into(), s.into())]))
                .unwrap_or_default();
            assert_eq!(metadata, expected_metadata);
        }
    }

    #[test]
    fn provider_quota_guidance_reaches_the_app_only_with_its_runtime_reason() {
        let hint = "replenish_provider_balance_or_adjust_quota";
        for (domain, reason, action, admitted) in [
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_RATE_LIMITED", hint, true),
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_RATE_LIMITED", "private", false),
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_AUTH_FAILED", hint, false),
            ("foreign", "AI_PROVIDER_RATE_LIMITED", hint, false),
        ] {
            let info = GoogleRpcErrorInfo {
                reason: reason.into(),
                domain: domain.into(),
                metadata: HashMap::from([
                    ("action_hint".into(), action.into()),
                    ("retryable".into(), "false".into()),
                    ("provider_message".into(), "private".into()),
                ]),
            };
            let details = GoogleRpcStatus {
                code: Code::FailedPrecondition as i32,
                message: "private".into(),
                details: vec![prost_types::Any {
                    type_url: ERROR_INFO_TYPE_URL.into(),
                    value: info.encode_to_vec(),
                }],
            };
            let status = Status::with_details(
                Code::FailedPrecondition,
                "private",
                details.encode_to_vec().into(),
            );
            let error = local_app_error_from_status(status);
            if admitted {
                assert_eq!(error.reason_code(), LocalAppReasonCode::AiProviderRateLimited);
                assert_eq!(
                    error.reason_metadata(),
                    &BTreeMap::from([("action_hint".into(), hint.into())])
                );
            } else if domain != ERROR_INFO_DOMAIN {
                assert_eq!(error.reason_code(), LocalAppReasonCode::RuntimeServiceErrorUnclassified);
                assert_eq!(
                    error.reason_metadata(),
                    &BTreeMap::from([("grpc_status_code".into(), (Code::FailedPrecondition as i32).to_string())])
                );
            } else {
                assert!(error.reason_metadata().is_empty());
            }
            assert!(!error.retryable());
            assert!(!error.to_string().contains("private"));
        }
    }

    #[test]
    fn cloud_binding_hints_expose_only_owner_actions() {
        for (domain, reason, hint, admitted) in [
            (ERROR_INFO_DOMAIN, "AI_CONFIG_INVALID", "configure_azure_model_deployment", true),
            (ERROR_INFO_DOMAIN, "AI_CONFIG_INVALID", "configure_bedrock_model_invocation", true),
            (ERROR_INFO_DOMAIN, "AI_TEXT_OUTPUT_INCOMPLETE", "review_text_output_budget", true),
            (ERROR_INFO_DOMAIN, "AI_TEXT_OUTPUT_INCOMPLETE", "private", false),
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_AUTH_FAILED", "review_text_output_budget", false),
            ("foreign", "AI_TEXT_OUTPUT_INCOMPLETE", "review_text_output_budget", false),
            (ERROR_INFO_DOMAIN, "AI_CONFIG_INVALID", "private", false),
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_AUTH_FAILED", "configure_azure_model_deployment", false),
            ("foreign", "AI_CONFIG_INVALID", "configure_azure_model_deployment", false),
        ] {
            let info = GoogleRpcErrorInfo {
                reason: reason.into(),
                domain: domain.into(),
                metadata: HashMap::from([("action_hint".into(), hint.into()), ("endpoint".into(), "private".into())]),
            };
            let expected = if admitted {
                BTreeMap::from([("action_hint".into(), hint.into())])
            } else {
                BTreeMap::new()
            };
            assert_eq!(public_reason_metadata(Some(&info)), expected);
        }
    }

    #[test]
    fn connector_input_format_is_public_bounded_desktop_only_metadata() {
        for (domain, reason, format, admitted) in [
            (ERROR_INFO_DOMAIN, "AI_CONNECTOR_INVALID", "mubert-customer-pair-v1", true),
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_AUTH_FAILED", "mubert-customer-pair-v1", false),
            ("foreign", "AI_CONNECTOR_INVALID", "mubert-customer-pair-v1", false),
            (ERROR_INFO_DOMAIN, "AI_CONNECTOR_INVALID", "private-credential-value", false),
        ] {
            let info = GoogleRpcErrorInfo { reason: reason.into(), domain: domain.into(), metadata: HashMap::from([
                ("input_format".into(), format.into()), ("provider_message".into(), "private-body".into()),
                ("api_key".into(), "private-key".into()),
            ]) };
            let details = GoogleRpcStatus { code: Code::InvalidArgument as i32, message: "private-status".into(), details: vec![prost_types::Any { type_url: ERROR_INFO_TYPE_URL.into(), value: info.encode_to_vec() }] };
            let status = Status::with_details(Code::InvalidArgument, "private-status", details.encode_to_vec().into());
            let expected = if admitted { BTreeMap::from([("input_format".into(), "mubert-customer-pair-v1".into())]) } else { BTreeMap::new() };
            assert_eq!(desktop_runtime_reason_metadata(&status), expected);
            assert!(local_app_error_from_status(status).reason_metadata().is_empty());
        }
    }

    #[test]
    fn content_refusal_metadata_is_a_closed_set_without_dynamic_details() {
        let mut info = GoogleRpcErrorInfo {
            reason: "AI_CONTENT_FILTER_BLOCKED".into(),
            domain: ERROR_INFO_DOMAIN.into(),
            metadata: HashMap::from([
                ("rule_id".into(), "github-classic-pat".into()),
                ("failure_stage".into(), "input".into()),
                ("content_part".into(), "history".into()),
                ("diagnostic_stage".into(), "private-marker".into()),
                ("capability".into(), "private-marker".into()),
                ("provider_message".into(), "private-marker".into()),
            ]),
        };
        let expected = BTreeMap::from([
            ("rule_id".into(), "github-classic-pat".into()),
            ("failure_stage".into(), "input".into()),
            ("content_part".into(), "history".into()),
        ]);
        assert_eq!(public_reason_metadata(Some(&info)), expected);
        info.metadata
            .insert("content_part".into(), "private-marker".into());
        assert!(!public_reason_metadata(Some(&info)).contains_key("content_part"));
        info.metadata
            .insert("rule_id".into(), "private-marker".into());
        assert!(public_reason_metadata(Some(&info)).is_empty());
        info.domain = "foreign-owner".into();
        assert!(public_reason_metadata(Some(&info)).is_empty());
    }

    fn integration_status(domain: &str, reason: &str, value: &str, code: Code) -> Status {
        let info = GoogleRpcErrorInfo {
            reason: reason.to_string(),
            domain: domain.to_string(),
            metadata: HashMap::from([
                ("integration_reason".to_string(), value.to_string()),
                ("provider_message".to_string(), "private-provider-detail".to_string()),
            ]),
        };
        let details = GoogleRpcStatus {
            code: code as i32,
            message: "private-status-message".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        Status::with_details(code, "private-status-message", details.encode_to_vec().into())
    }

    #[test]
    fn integration_owner_code_reaches_both_native_carriers_without_raw_error_text() {
        for (reason, code, expected, value) in [
            ("LOCAL_APP_OPERATION_UNAVAILABLE", Code::AlreadyExists, LocalAppReasonCode::OperationUnavailable, "INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED"),
            ("LOCAL_APP_OWNER_UNAVAILABLE", Code::Unavailable, LocalAppReasonCode::OwnerUnavailable, "INTEGRATION_DISCOVERY_FAILED"),
            ("LOCAL_APP_OPERATION_UNAVAILABLE", Code::InvalidArgument, LocalAppReasonCode::OperationUnavailable, "INTEGRATION_MEDIA_INVALID"),
            ("LOCAL_APP_OPERATION_UNAVAILABLE", Code::FailedPrecondition, LocalAppReasonCode::OperationUnavailable, "INTEGRATION_MEDIA_UNAVAILABLE"),
            ("LOCAL_APP_OPERATION_UNAVAILABLE", Code::FailedPrecondition, LocalAppReasonCode::OperationUnavailable, "INTEGRATION_MEDIA_INTEGRITY_INVALID"),
            ("LOCAL_APP_OWNER_UNAVAILABLE", Code::Unavailable, LocalAppReasonCode::OwnerUnavailable, "INTEGRATION_RESULT_RECORD_UNAVAILABLE"),
            ("LOCAL_APP_OPERATION_UNAVAILABLE", Code::FailedPrecondition, LocalAppReasonCode::OperationUnavailable, "INTEGRATION_SUBSCRIPTION_REQUIRED"),
        ] {
            let status = integration_status(ERROR_INFO_DOMAIN, reason, value, code);
            let metadata = BTreeMap::from([("integration_reason".to_string(), value.to_string())]);
            assert_eq!(desktop_runtime_reason_metadata(&status), metadata);
            let error = local_app_error_from_status(status);
            assert_eq!(error.reason_code(), expected);
            assert_eq!(error.reason_metadata(), &metadata);
            assert!(!error.to_string().contains("private"));
        }
    }

    #[test]
    fn go_invalid_configuration_status_reaches_actual_desktop_and_app_carriers() {
        use base64::Engine;
        let wire = base64::engine::general_purpose::STANDARD
            .decode(include_str!("../testdata/integration-invalid-configuration-status.b64").trim())
            .unwrap();
        let decoded = GoogleRpcStatus::decode(wire.as_slice()).unwrap();
        assert_eq!(decoded.code, Code::InvalidArgument as i32);
        let status = Status::with_details(Code::InvalidArgument, decoded.message, wire.into());
        let metadata = BTreeMap::from([(
            "integration_reason".to_string(),
            "INTEGRATION_CONFIGURATION_INVALID".to_string(),
        )]);
        let desktop: crate::DesktopFirstPartyProductError =
            crate::desktop_unary::runtime_status_error(status.clone()).into();
        assert_eq!(desktop.reason_code(), "LOCAL_APP_OPERATION_UNAVAILABLE");
        assert_eq!(desktop.reason_metadata(), &metadata);
        assert!(!desktop.retryable());
        let app = local_app_error_from_status(status);
        assert_eq!(app.reason_code(), LocalAppReasonCode::OperationUnavailable);
        assert_eq!(app.reason_metadata(), &metadata);
    }

    #[test]
    fn integration_input_resource_and_stop_refusals_keep_bounded_owner_metadata() {
        for (code, value) in [
            (Code::InvalidArgument, "INTEGRATION_INPUT_INVALID"),
            (Code::NotFound, "INTEGRATION_TARGET_NOT_FOUND"),
            (Code::PermissionDenied, "INTEGRATION_PERMISSION_REQUIRED"),
            (Code::ResourceExhausted, "INTEGRATION_SETUP_LIMIT"),
            (Code::Cancelled, "INTEGRATION_SETUP_STOPPED"),
        ] {
            let status = integration_status(
                ERROR_INFO_DOMAIN,
                "LOCAL_APP_OPERATION_UNAVAILABLE",
                value,
                code,
            );
            let desktop = crate::desktop_unary::runtime_status_error(status.clone());
            assert_eq!(desktop.reason_code(), "LOCAL_APP_OPERATION_UNAVAILABLE");
            assert_eq!(
                desktop.reason_metadata(),
                &BTreeMap::from([("integration_reason".to_string(), value.to_string())])
            );
            let app = local_app_error_from_status(status);
            assert_eq!(app.reason_code(), LocalAppReasonCode::OperationUnavailable);
            assert_eq!(app.reason_metadata(), desktop.reason_metadata());
            assert!(!desktop.reason_metadata().contains_key("provider_message"));
        }
    }

    #[test]
    fn integration_metadata_rejects_foreign_domain_reason_and_non_code_content() {
        let too_long = format!("INTEGRATION_{}", "A".repeat(81));
        for (domain, reason, value) in [
            ("other.owner", "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED"),
            (ERROR_INFO_DOMAIN, "AI_PROVIDER_UNAVAILABLE", "INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_FUTURE_REASON"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_token"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_TOKEN_123"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_ERROR\nPRIVATE"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", "INTEGRATION_ERROR: private detail"),
            (ERROR_INFO_DOMAIN, "LOCAL_APP_OPERATION_UNAVAILABLE", too_long.as_str()),
        ] {
            let status = integration_status(domain, reason, value, Code::Unavailable);
            assert!(desktop_runtime_reason_metadata(&status).is_empty());
            assert!(local_app_error_from_status(status).reason_metadata().is_empty());
        }
        let raw = Status::already_exists("INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED");
        assert!(desktop_runtime_reason_metadata(&raw).is_empty());
        assert!(local_app_error_from_status(raw).reason_metadata().get("integration_reason").is_none());
    }

    #[test]
    fn protected_text_behavior_failures_stay_typed() {
        for (name, reason) in [
            ("AI_TEXT_BEHAVIOR_UNSUPPORTED", LocalAppReasonCode::AiTextBehaviorUnsupported),
            ("AI_TEXT_BEHAVIOR_AMBIGUOUS", LocalAppReasonCode::AiTextBehaviorAmbiguous),
            ("AI_TEXT_OUTPUT_INCOMPLETE", LocalAppReasonCode::AiTextOutputIncomplete),
            ("AI_TOOL_CALL_INVALID", LocalAppReasonCode::AiToolCallInvalid),
            ("AI_REASONING_CONTINUITY_INVALID", LocalAppReasonCode::AiReasoningContinuityInvalid),
            ("AI_EXECUTION_INTERRUPTED", LocalAppReasonCode::AiExecutionInterrupted),
            ("AI_MEDIA_IDEMPOTENCY_CONFLICT", LocalAppReasonCode::AiMediaIdempotencyConflict),
            ("AI_INPUT_LIMIT_EXCEEDED", LocalAppReasonCode::AiInputLimitExceeded),
        ] {
            assert_eq!(local_app_reason_from_runtime_reason(name), Some(reason));
        }
        assert!(ReasonCode::from_str_name("AI_INPUT_LIMIT_EXCEEDED").is_some());
        assert_eq!(
            LocalAppReasonCode::AiInputLimitExceeded.as_str(),
            "ai-input-limit-exceeded"
        );
    }

    #[test]
    fn a_broken_turn_is_distinct_from_losing_the_protected_connection() {
        let pipe = Status::from_error(Box::new(std::io::Error::from(std::io::ErrorKind::BrokenPipe)));
        let remote = Status::unknown(pipe.message());
        assert_eq!(desktop_bare_status_parts(&pipe).0, "runtime-service-unavailable");
        assert_eq!(local_app_error_from_status(pipe).reason_code(), LocalAppReasonCode::RuntimeServiceUnavailable);
        assert_eq!(desktop_bare_status_parts(&remote).0, RUNTIME_SERVICE_ERROR_UNCLASSIFIED);
        assert_eq!(local_app_error_from_status(remote).reason_code(), LocalAppReasonCode::RuntimeServiceErrorUnclassified);
        for code in [Code::Internal, Code::Unavailable] {
            let status = integration_status(ERROR_INFO_DOMAIN, "AI_STREAM_BROKEN", "ignored", code);
            let error = local_app_error_from_status(status);
            assert_eq!(error.reason_code(), LocalAppReasonCode::AiStreamBroken);
            assert_eq!(error.reason_code().as_str(), "ai-stream-broken");
            assert!(error.reason_metadata().is_empty());
        }
        for (reason, expected) in [
            ("LOCAL_APP_SESSION_REVOKED", LocalAppReasonCode::Revoked),
            ("LOCAL_APP_ACCOUNT_CHANGED", LocalAppReasonCode::AccountChanged),
            ("REALM_CONFLICT", LocalAppReasonCode::ContentConflict),
            ("LOCAL_APP_PROCESS_MISMATCH", LocalAppReasonCode::ProcessReplaced),
            ("PROTECTED_LOCAL_BOOT_EPOCH_MISMATCH", LocalAppReasonCode::RuntimeRestarted),
        ] {
            let status = integration_status(ERROR_INFO_DOMAIN, reason, "ignored", Code::Internal);
            assert_eq!(local_app_error_from_status(status).reason_code(), expected);
        }
        // Only Runtime ErrorInfo owns the classification. Neither a message
        // nor a foreign domain can disguise a failed protected transport.
        for status in [
            Status::unavailable("AI_STREAM_BROKEN"),
            integration_status("foreign", "AI_STREAM_BROKEN", "ignored", Code::Unavailable),
        ] {
            assert_eq!(local_app_error_from_status(status).reason_code(),
                LocalAppReasonCode::RuntimeServiceUnavailable);
        }
        for status in [
            Status::cancelled("turn"),
            integration_status(ERROR_INFO_DOMAIN, "ACTION_EXECUTED", "ignored", Code::Cancelled),
        ] {
            assert_eq!(local_app_error_from_status(status).reason_code(), LocalAppReasonCode::Canceled);
        }
    }

    #[test]
    fn interrupted_cloud_turn_retains_only_the_runtime_uncertainty_hint() {
        let hint = "confirm_outcome_and_charges_before_new_request";
        for (reason, code, expected) in [
            ("AI_STREAM_BROKEN", Code::Internal, LocalAppReasonCode::AiStreamBroken),
            ("AI_PROVIDER_TIMEOUT", Code::DeadlineExceeded, LocalAppReasonCode::AiProviderTimeout),
            ("AI_PROVIDER_UNAVAILABLE", Code::Unavailable, LocalAppReasonCode::AiProviderUnavailable),
        ] {
            let mut info = GoogleRpcErrorInfo {
                reason: reason.into(),
                domain: ERROR_INFO_DOMAIN.into(),
                metadata: HashMap::from([("action_hint".into(), hint.into()), ("retryable".into(), "false".into())]),
            };
            let details = GoogleRpcStatus {
                code: code as i32,
                message: String::new(),
                details: vec![prost_types::Any {
                    type_url: ERROR_INFO_TYPE_URL.into(),
                    value: info.encode_to_vec(),
                }],
            };
            let error = local_app_error_from_status(Status::with_details(code, "", details.encode_to_vec().into()));
            assert_eq!(error.reason_code(), expected);
            assert!(!error.retryable());
            assert_eq!(error.reason_metadata().get("action_hint").map(String::as_str), Some(hint));
            info.metadata.insert("action_hint".into(), "unexpected provider text".into());
            assert!(public_reason_metadata(Some(&info)).is_empty());
        }
        let unrelated = GoogleRpcErrorInfo {
            reason: "AI_PROVIDER_AUTH_FAILED".into(),
            domain: ERROR_INFO_DOMAIN.into(),
            metadata: HashMap::from([("action_hint".into(), hint.into())]),
        };
        assert!(public_reason_metadata(Some(&unrelated)).is_empty());
    }

    #[test]
    fn ai_business_rejections_do_not_become_session_failures() {
        for (name, code, expected, public) in [
            ("AI_PROVIDER_ENDPOINT_FORBIDDEN", Code::FailedPrecondition, LocalAppReasonCode::AiProviderEndpointForbidden, "ai-provider-endpoint-forbidden"),
            ("AI_MEDIA_JOB_NOT_FOUND", Code::NotFound, LocalAppReasonCode::AiMediaJobNotFound, "ai-media-job-not-found"),
            ("AI_MEDIA_JOB_NOT_CANCELLABLE", Code::FailedPrecondition, LocalAppReasonCode::AiMediaJobNotCancellable, "ai-media-job-not-cancellable"),
            ("AI_CONFIG_REVISION_CONFLICT", Code::FailedPrecondition, LocalAppReasonCode::AiConfigRevisionConflict, "ai-config-revision-conflict"),
        ] {
            assert!(ReasonCode::from_str_name(name).is_some());
            let status = integration_status(ERROR_INFO_DOMAIN, name, "ignored", code);
            let error = local_app_error_from_status(status);
            assert_eq!(error.reason_code(), expected);
            assert_eq!(error.reason_code().as_str(), public);
            assert!(!error.retryable());
            assert!(error.reason_metadata().is_empty());
        }
        // A bare, unclassified FailedPrecondition still fails closed.
        assert_eq!(local_app_error_from_status(Status::failed_precondition("private"))
            .reason_code(), LocalAppReasonCode::RuntimeServiceErrorUnclassified);
    }

    #[test]
    fn business_failures_keep_the_owner_reason_without_retiring_the_transport() {
        for (reason, code, expected) in [
            ("AGENT_AI_CONFIG_CAPABILITY_MISMATCH", Code::FailedPrecondition, LocalAppReasonCode::AiConfigInvalid),
            ("LOCAL_APP_OPERATION_UNAVAILABLE", Code::FailedPrecondition, LocalAppReasonCode::OperationUnavailable),
            ("LOCAL_APP_OWNER_UNAVAILABLE", Code::Unavailable, LocalAppReasonCode::OwnerUnavailable),
            ("APP_STORAGE_UNAVAILABLE", Code::FailedPrecondition, LocalAppReasonCode::UpstreamFailed),
            ("ARTIFACT_UPLOAD_CONTENT_MISMATCH", Code::FailedPrecondition, LocalAppReasonCode::ArtifactContentInvalid),
            ("ARTIFACT_UPLOAD_TOO_LARGE", Code::ResourceExhausted, LocalAppReasonCode::ResourceExhausted),
            ("APP_STORAGE_CONTENT_CONFLICT", Code::Aborted, LocalAppReasonCode::ContentConflict),
            ("REALM_CONFLICT", Code::FailedPrecondition, LocalAppReasonCode::ContentConflict),
            ("REALM_CONTRACT_INVALID", Code::Internal, LocalAppReasonCode::ContractInvalid),
            ("REALM_UNAVAILABLE", Code::Unavailable, LocalAppReasonCode::RealmUnavailable),
            ("AGENT_AI_CONFIG_REVISION_CONFLICT", Code::Aborted, LocalAppReasonCode::AiConfigRevisionConflict),
        ] {
            let error = local_app_error_from_status(integration_status(ERROR_INFO_DOMAIN, reason, "private", code));
            assert_eq!(error.reason_code(), expected);
            assert_eq!(error.runtime_reason_code(), Some(reason));
            assert!(error.reason_metadata().is_empty());
        }
    }

    #[test]
    fn execute_deadline_is_a_typed_timeout_that_keeps_the_channel() {
        let elapsed = local_app_execute_error_from_status(Status::deadline_exceeded("deadline"), false);
        assert_eq!(elapsed.reason_code(), LocalAppReasonCode::Timeout);
        assert_eq!(elapsed.reason_code().as_str(), "timeout");
        assert!(elapsed.retryable());
        // Runtime's deadline reset arrives as Cancelled once the deadline has
        // elapsed; before it, Cancelled stays a cancel.
        let reset = local_app_execute_error_from_status(Status::cancelled("stream reset"), true);
        assert_eq!(reset.reason_code(), LocalAppReasonCode::Timeout);
        assert!(reset.retryable());
        assert_eq!(
            local_app_execute_error_from_status(Status::cancelled("canceled"), false).reason_code(),
            LocalAppReasonCode::Canceled
        );
        // An ordinary operation's deadline also belongs to the request.
        assert_eq!(
            local_app_error_from_status(Status::deadline_exceeded("deadline")).reason_code(),
            LocalAppReasonCode::Timeout
        );
        assert_eq!(
            local_app_execute_error_from_status(Status::unavailable("gone"), true).reason_code(),
            LocalAppReasonCode::RuntimeServiceUnavailable
        );
        let info = GoogleRpcErrorInfo {
            reason: "AI_PROVIDER_TIMEOUT".to_string(),
            domain: ERROR_INFO_DOMAIN.to_string(),
            metadata: HashMap::new(),
        };
        let details = GoogleRpcStatus {
            code: Code::DeadlineExceeded as i32,
            message: "provider deadline".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        let provider = |deadline_elapsed| {
            local_app_execute_error_from_status(
                Status::with_details(
                    Code::DeadlineExceeded,
                    "provider deadline",
                    details.encode_to_vec().into(),
                ),
                deadline_elapsed,
            )
        };
        assert_eq!(
            provider(false).reason_code(),
            LocalAppReasonCode::AiProviderTimeout
        );
        // Past the call's own deadline the typed provider timeout is that deadline.
        assert_eq!(provider(true).reason_code(), LocalAppReasonCode::Timeout);
        let hint = "confirm_outcome_and_charges_before_new_request";
        let mut timed = info;
        timed.metadata.insert("action_hint".into(), hint.into());
        for (reason, expected) in [
            ("AI_PROVIDER_TIMEOUT", LocalAppReasonCode::AiProviderTimeout),
            ("AI_EXECUTION_INTERRUPTED", LocalAppReasonCode::AiExecutionInterrupted),
        ] {
            timed.reason = reason.into();
            let mut late = details.clone();
            late.details[0].value = timed.encode_to_vec();
            let projected = local_app_execute_error_from_status(
                Status::with_details(Code::DeadlineExceeded, "late", late.encode_to_vec().into()),
                true,
            );
            assert_eq!(projected.reason_code(), expected);
            if expected == LocalAppReasonCode::AiProviderTimeout {
                assert_eq!(projected.reason_metadata().get("action_hint").map(String::as_str), Some(hint));
            }
        }
    }

    #[test]
    fn protected_access_unavailable_stays_typed() {
        assert_eq!(
            local_app_reason_from_runtime_reason("LOCAL_APP_OPERATION_UNAVAILABLE"),
            Some(LocalAppReasonCode::OperationUnavailable)
        );
        assert_eq!(
            host_reason_from_runtime_reason("LOCAL_APP_OPERATION_UNAVAILABLE"),
            Some(NimiHostErrorReasonCode::LocalAppOperationUnavailable)
        );
        assert_eq!(
            local_app_reason_from_runtime_reason("LOCAL_APP_OWNER_UNAVAILABLE"),
            Some(LocalAppReasonCode::OwnerUnavailable)
        );
        assert_ne!(
            local_app_reason_from_runtime_reason("LOCAL_APP_ACCESS_DENIED"),
            local_app_reason_from_runtime_reason("LOCAL_APP_OWNER_UNAVAILABLE")
        );
        for (runtime_reason, expected) in [
            (
                "AI_LOCAL_DRIVER_UNAVAILABLE",
                LocalAppReasonCode::AiLocalDriverUnavailable,
            ),
            (
                "AI_LOCAL_SELECTION_NOT_FOUND",
                LocalAppReasonCode::AiLocalSelectionNotFound,
            ),
            (
                "AI_LOCAL_CAPABILITY_MISMATCH",
                LocalAppReasonCode::AiLocalCapabilityMismatch,
            ),
            (
                "AI_LOCAL_CONFIGURATION_NOT_CONFIGURED",
                LocalAppReasonCode::AiLocalConfigurationNotConfigured,
            ),
            (
                "AI_LOCAL_ASSET_INCOMPATIBLE",
                LocalAppReasonCode::AiLocalAssetIncompatible,
            ),
            (
                "AI_LOCAL_ASSET_SLOT_MISSING",
                LocalAppReasonCode::AiLocalAssetSlotMissing,
            ),
        ] {
            assert_eq!(
                local_app_reason_from_runtime_reason(runtime_reason),
                Some(expected)
            );
        }
    }

    #[test]
    fn autonomy_revision_conflict_preserves_the_runtime_reason_without_retry() {
        let reason = "AGENT_AUTONOMY_REVISION_CONFLICT";
        let status = integration_status(ERROR_INFO_DOMAIN, reason, "ignored", Code::Aborted);
        let desktop: crate::DesktopFirstPartyProductError =
            crate::desktop_unary::runtime_status_error(status.clone()).into();
        assert_eq!(desktop.reason_code(), reason);
        assert!(!desktop.retryable());
        let app = local_app_error_from_status(status);
        assert_eq!(app.reason_code().as_str(), "agent-autonomy-revision-conflict");
        assert_eq!(app.runtime_reason_code(), Some(reason));
        assert!(!app.retryable());
    }

    #[test]
    fn presentation_conflict_and_validation_failures_keep_exact_public_reasons() {
        for (runtime_reason, expected) in [
            (
                "AGENT_PRESENTATION_REVISION_CONFLICT",
                LocalAppReasonCode::AgentPresentationRevisionConflict,
            ),
            (
                "AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID",
                LocalAppReasonCode::AgentPresentationAssetStructureInvalid,
            ),
            (
                "AGENT_PRESENTATION_ASSET_TOO_LARGE",
                LocalAppReasonCode::AgentPresentationAssetTooLarge,
            ),
            (
                "AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH",
                LocalAppReasonCode::AgentPresentationAssetIntegrityMismatch,
            ),
            (
                "AGENT_PRESENTATION_BACKEND_INCOMPATIBLE",
                LocalAppReasonCode::AgentPresentationBackendIncompatible,
            ),
        ] {
            assert_eq!(
                local_app_reason_from_runtime_reason(runtime_reason),
                Some(expected)
            );
        }
    }

    #[test]
    fn app_activity_failures_reuse_existing_local_app_reasons() {
        for (runtime_reason, expected) in [
            ("APP_ACTIVITY_INPUT_INVALID", LocalAppReasonCode::InvalidPayload),
            ("APP_ACTIVITY_REVISION_CONFLICT", LocalAppReasonCode::ContentConflict),
            ("APP_ACTIVITY_NOT_FOUND", LocalAppReasonCode::NotFound),
            ("APP_ACTIVITY_TOO_LARGE", LocalAppReasonCode::ObjectTooLarge),
            ("APP_ACTIVITY_PAGE_TOKEN_INVALID", LocalAppReasonCode::InvalidCursor),
            ("APP_ACTIVITY_CURSOR_EXPIRED", LocalAppReasonCode::InvalidCursor),
            ("APP_ACTIVITY_AGENT_UNAVAILABLE", LocalAppReasonCode::NotFound),
            ("APP_ACTIVITY_UNAVAILABLE", LocalAppReasonCode::UpstreamFailed),
            ("APP_ACTIVITY_OPEN_REQUEST_UNAVAILABLE", LocalAppReasonCode::NotFound),
        ] {
            // Each name must stay a generated Runtime reason, not a local alias.
            assert!(
                ReasonCode::from_str_name(runtime_reason).is_some(),
                "{runtime_reason}"
            );
            assert_eq!(
                local_app_reason_from_runtime_reason(runtime_reason),
                Some(expected),
                "{runtime_reason}"
            );
        }

        let info = GoogleRpcErrorInfo {
            reason: "APP_ACTIVITY_CURSOR_EXPIRED".to_string(),
            domain: ERROR_INFO_DOMAIN.to_string(),
            metadata: HashMap::new(),
        };
        let details = GoogleRpcStatus {
            code: Code::OutOfRange as i32,
            message: "cursor precedes the retained range".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        let error = local_app_error_from_status(Status::with_details(
            Code::OutOfRange,
            "cursor precedes the retained range",
            details.encode_to_vec().into(),
        ));
        assert_eq!(error.reason_code(), LocalAppReasonCode::InvalidCursor);
        assert!(!error.retryable());
        assert!(error.reason_metadata().is_empty());
    }

    #[test]
    fn persona_realm_failures_use_generated_reason_enums() {
        assert_eq!(
            local_app_realm_reason_from_response(
                ReasonCode::RealmConflict as i32,
                AccountReasonCode::BrokerConflict as i32,
            ),
            Some(LocalAppReasonCode::ContentConflict)
        );
        assert_eq!(
            local_app_realm_reason_from_response(
                ReasonCode::RealmContractInvalid as i32,
                AccountReasonCode::BrokerResponseTooLarge as i32,
            ),
            Some(LocalAppReasonCode::ResponseTooLarge)
        );
        assert_eq!(
            local_app_realm_reason_from_response(
                ReasonCode::AppMessagePayloadTooLarge as i32,
                AccountReasonCode::BrokerRequestInvalid as i32,
            ),
            Some(LocalAppReasonCode::RequestTooLarge)
        );
    }

    #[test]
    fn media_validation_failures_stay_typed_for_local_apps() {
        for (runtime_reason, expected) in [
            ("ARTIFACT_MIME_MISMATCH", "artifact-mime-mismatch"),
            ("AI_MODALITY_NOT_SUPPORTED", "ai-modality-not-supported"),
            ("AI_MEDIA_SPEC_INVALID", "ai-media-spec-invalid"),
            ("AI_MEDIA_OPTION_UNSUPPORTED", "ai-media-option-unsupported"),
            ("AI_MEDIA_STORAGE_NOT_CONFIGURED", "ai-media-storage-not-configured"),
            ("AI_MEDIA_STORAGE_AUTH_FAILED", "ai-media-storage-auth-failed"),
            ("AI_MEDIA_STORAGE_UNAVAILABLE", "ai-media-storage-unavailable"),
            ("AI_MEDIA_STORAGE_OPTION_UNSUPPORTED", "ai-media-storage-option-unsupported"),
            ("AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED", "ai-media-storage-cleanup-unconfirmed"),
        ] {
            assert_eq!(
                local_app_reason_from_runtime_reason(runtime_reason)
                    .map(LocalAppReasonCode::as_str),
                Some(expected)
            );
        }
    }

    #[test]
    fn media_failures_stay_typed_for_local_apps() {
        for (runtime_reason, expected) in [
            ("AI_FACE_REFERENCE_MISSING", "ai-face-reference-missing"),
            ("AI_FACE_REFERENCE_AMBIGUOUS", "ai-face-reference-ambiguous"),
            ("AI_FACE_TARGET_MISSING", "ai-face-target-missing"),
            ("AI_FACE_TARGET_AMBIGUOUS", "ai-face-target-ambiguous"),
            ("AI_VIDEO_DECODE_FAILED", "ai-video-decode-failed"),
            ("AI_VIDEO_ENCODE_FAILED", "ai-video-encode-failed"),
            ("AI_VIDEO_SESSION_OVERLOADED", "ai-video-session-overloaded"),
            (
                "AI_VIDEO_SESSION_GENERATION_INVALID",
                "ai-video-session-generation-invalid",
            ),
            ("AI_MEDIA_CODEC_UNAVAILABLE", "ai-media-codec-unavailable"),
            (
                "AI_LOCAL_EXECUTION_LOAD_FAILED",
                "ai-local-execution-load-failed",
            ),
            (
                "AI_LOCAL_EXECUTION_INFERENCE_FAILED",
                "ai-local-execution-inference-failed",
            ),
            ("AI_LOCAL_EXECUTION_CANCELED", "ai-local-execution-canceled"),
            (
                "AI_LOCAL_EXECUTION_PROCESS_CRASHED",
                "ai-local-execution-process-crashed",
            ),
            (
                "AI_LOCAL_EXECUTION_CONTENT_MISMATCH",
                "ai-local-execution-content-mismatch",
            ),
            (
                "AI_LOCAL_EXECUTION_OUT_OF_MEMORY",
                "ai-local-execution-out-of-memory",
            ),
            ("AI_VOICE_INPUT_INVALID", "ai-voice-input-invalid"),
            (
                "AI_VOICE_WORKFLOW_UNSUPPORTED",
                "ai-voice-workflow-unsupported",
            ),
            ("AI_VOICE_ASSET_NOT_FOUND", "ai-voice-asset-not-found"),
            ("AI_VOICE_ASSET_EXPIRED", "ai-voice-asset-expired"),
            (
                "AI_VOICE_ASSET_SCOPE_FORBIDDEN",
                "ai-voice-asset-scope-forbidden",
            ),
            (
                "AI_VOICE_TARGET_MODEL_MISMATCH",
                "ai-voice-target-model-mismatch",
            ),
        ] {
            assert_eq!(
                local_app_reason_from_runtime_reason(runtime_reason)
                    .map(LocalAppReasonCode::as_str),
                Some(expected)
            );
        }
    }

    #[test]
    fn missing_connector_is_a_configuration_failure_not_a_session_failure() {
        for code in [Code::NotFound, Code::FailedPrecondition] {
            let error = local_app_error_from_status(integration_status(
                ERROR_INFO_DOMAIN, "AI_CONNECTOR_NOT_FOUND", "private-connector", code,
            ));
            assert_eq!(error.reason_code(), LocalAppReasonCode::AiConnectorNotFound);
            assert_eq!(error.reason_code().as_str(), "ai-connector-not-found");
            assert!(error.reason_metadata().is_empty());
            assert!(!error.to_string().contains("private"));
        }
    }

    #[test]
    fn committed_cloud_target_failures_keep_typed_configuration_reasons() {
        for (runtime_reason, expected, public) in [
            (
                "AI_REMOTE_MODEL_CATALOG_STALE",
                LocalAppReasonCode::AiRemoteModelCatalogStale,
                "ai-remote-model-catalog-stale",
            ),
            (
                "CAPABILITY_CATALOG_MISMATCH",
                LocalAppReasonCode::CapabilityCatalogMismatch,
                "capability-catalog-mismatch",
            ),
            (
                "AI_CONNECTOR_DISABLED",
                LocalAppReasonCode::AiConnectorDisabled,
                "ai-connector-disabled",
            ),
            (
                "AI_CONNECTOR_CREDENTIAL_MISSING",
                LocalAppReasonCode::AiConnectorCredentialMissing,
                "ai-connector-credential-missing",
            ),
        ] {
            let error = local_app_error_from_status(integration_status(
                ERROR_INFO_DOMAIN,
                runtime_reason,
                "private-connector",
                Code::FailedPrecondition,
            ));
            assert_eq!(error.reason_code(), expected);
            assert_eq!(error.reason_code().as_str(), public);
            assert!(!error.retryable());
            assert!(error.reason_metadata().is_empty());
            assert!(!error.to_string().contains("private"));
        }
    }

    #[test]
    fn model_content_admission_failure_keeps_reason_without_private_binding() {
        let info = GoogleRpcErrorInfo {
            reason: "AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH".to_string(),
            domain: ERROR_INFO_DOMAIN.to_string(),
            metadata: HashMap::from([("loadout_id".to_string(), "private-binding".to_string())]),
        };
        let details = GoogleRpcStatus {
            code: Code::FailedPrecondition as i32,
            message: "private model path".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        let error = local_app_error_from_status(Status::with_details(
            Code::FailedPrecondition,
            "private model path",
            details.encode_to_vec().into(),
        ));
        assert_eq!(error.reason_code(), LocalAppReasonCode::AiLoadoutModelAssetContentMismatch);
        assert_eq!(error.reason_code().as_str(), "ai-loadout-model-asset-content-mismatch");
        assert!(error.reason_metadata().is_empty());
    }

    #[test]
    fn invalid_argument_voice_status_keeps_exact_reason_without_private_detail() {
        let info = GoogleRpcErrorInfo {
            reason: "AI_VOICE_TARGET_MODEL_MISMATCH".to_string(),
            domain: ERROR_INFO_DOMAIN.to_string(),
            metadata: HashMap::from([(
                "provider_message".to_string(),
                "private-provider-detail".to_string(),
            )]),
        };
        let details = GoogleRpcStatus {
            code: Code::InvalidArgument as i32,
            message: "private-provider-message".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        let error = local_app_error_from_status(Status::with_details(
            Code::InvalidArgument,
            "private-provider-message",
            details.encode_to_vec().into(),
        ));

        assert_eq!(
            error.reason_code(),
            LocalAppReasonCode::AiVoiceTargetModelMismatch
        );
        assert!(error.reason_metadata().is_empty());
        assert!(!error.to_string().contains("private-provider"));
    }

    #[test]
    fn desktop_app_policy_keeps_only_public_reason_and_revision() {
        let info = GoogleRpcErrorInfo {
            reason: "APP_PACKAGE_POLICY_BLOCKED".to_string(),
            domain: ERROR_INFO_DOMAIN.to_string(),
            metadata: HashMap::from([
                (
                    "policy_reason".to_string(),
                    "maintainer-suspended".to_string(),
                ),
                ("policy_revision".to_string(), "7".to_string()),
                ("private_detail".to_string(), "not-public".to_string()),
            ]),
        };
        let details = GoogleRpcStatus {
            code: Code::FailedPrecondition as i32,
            message: "private-status-message".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        let status = Status::with_details(
            Code::FailedPrecondition,
            "private-status-message",
            details.encode_to_vec().into(),
        );
        assert_eq!(
            runtime_reason(&status).as_deref(),
            Some("APP_PACKAGE_POLICY_BLOCKED")
        );
        assert_eq!(
            desktop_runtime_reason_metadata(&status),
            BTreeMap::from([
                (
                    "policy_reason".to_string(),
                    "maintainer-suspended".to_string()
                ),
                ("policy_revision".to_string(), "7".to_string()),
            ])
        );
        assert!(desktop_runtime_reason_metadata(&Status::internal("not-public")).is_empty());
    }

    #[test]
    fn bare_resource_exhausted_maps_to_non_retryable_resource_exhausted() {
        let bare = Status::resource_exhausted("received message larger than max (11293163 vs. 8388608)");
        let host_err = host_error_from_status(bare.clone());
        assert_eq!(host_err.reason_code(), NimiHostErrorReasonCode::ResourceExhausted);
        assert_eq!(host_err.reason_code().as_str(), "resource-exhausted");
        assert!(!host_err.retryable());
        assert!(host_err.reason_metadata().is_empty());

        let local_err = local_app_error_from_status(bare);
        assert_eq!(local_err.reason_code(), LocalAppReasonCode::ResourceExhausted);
        assert_eq!(local_err.reason_code().as_str(), "resource-exhausted");
        assert!(!local_err.retryable());
        assert!(local_err.reason_metadata().is_empty());

        // Typed ResourceExhausted statuses preserve their declared reasonCode and retryability.
        let make_typed = |reason: &str, retryable_meta: Option<&str>| {
            let mut metadata = HashMap::new();
            if let Some(value) = retryable_meta {
                metadata.insert("retryable".to_string(), value.to_string());
            }
            let info = GoogleRpcErrorInfo {
                reason: reason.to_string(),
                domain: ERROR_INFO_DOMAIN.to_string(),
                metadata,
            };
            let details = GoogleRpcStatus {
                code: Code::ResourceExhausted as i32,
                message: String::new(),
                details: vec![prost_types::Any {
                    type_url: ERROR_INFO_TYPE_URL.to_string(),
                    value: info.encode_to_vec(),
                }],
            };
            Status::with_details(Code::ResourceExhausted, "", details.encode_to_vec().into())
        };

        for (name, retryable) in [
            ("AI_PROVIDER_RATE_LIMITED", true),
            ("AI_AUDIO_INPUT_TOO_LARGE", false),
            ("AI_JOB_CAPACITY_EXCEEDED", true),
        ] {
            let declared = if retryable { "true" } else { "false" };
            let error = host_error_from_status(make_typed(name, Some(declared)));
            assert_eq!(error.reason_code().as_str(), name);
            assert_eq!(error.retryable(), retryable);
        }
        let unknown = local_app_error_from_status(make_typed("UNKNOWN_LIMIT", Some("true")));
        assert_eq!(unknown.reason_code(), LocalAppReasonCode::ResourceExhausted);
        assert!(!unknown.retryable());
        let rate_limited = local_app_error_from_status(make_typed("AI_PROVIDER_RATE_LIMITED", None));
        assert_eq!(rate_limited.reason_code(), LocalAppReasonCode::AiProviderRateLimited);
        assert!(rate_limited.retryable());

        let audio_too_large =
            crate::desktop_unary::runtime_status_error(make_typed("AI_AUDIO_INPUT_TOO_LARGE", Some("false")));
        assert_eq!(audio_too_large.reason_code(), "AI_AUDIO_INPUT_TOO_LARGE");
        assert!(!audio_too_large.retryable());

        let job_capacity =
            crate::desktop_unary::runtime_status_error(make_typed("AI_JOB_CAPACITY_EXCEEDED", None));
        assert_eq!(job_capacity.reason_code(), "AI_JOB_CAPACITY_EXCEEDED");
        assert!(job_capacity.retryable());
    }

    #[test]
    fn host_cancellation_preserves_the_same_control_owner_as_desktop_cancellation() {
        for (status, expected) in [
            (Status::cancelled("one call"), "runtime-request-canceled"),
            (Status::deadline_exceeded("one call"), "RUNTIME_GRPC_DEADLINE_EXCEEDED"),
            (Status::unavailable("pipe closed"), "runtime-service-unavailable"),
        ] {
            let (reason, retryable, _) = desktop_bare_status_parts(&status);
            let host = host_error_from_status(status);
            assert_eq!(host.reason_code().as_str(), expected);
            assert_eq!(reason, expected);
            assert_eq!(host.retryable(), retryable);
        }
        let revoked = integration_status(ERROR_INFO_DOMAIN, "LOCAL_APP_SESSION_REVOKED", "ignored", Code::Cancelled);
        assert_eq!(host_error_from_status(revoked).reason_code(),
            NimiHostErrorReasonCode::LocalDevelopmentSessionRevoked);
    }

    #[test]
    fn arbitrary_status_detail_is_not_projected() {
        let unknown = integration_status(ERROR_INFO_DOMAIN, "PRIVATE_VALUE", "private", Code::Unavailable);
        assert_eq!(local_app_error_from_status(unknown.clone()).reason_code(), LocalAppReasonCode::RuntimeServiceErrorUnclassified);
        assert_eq!(crate::desktop_unary::runtime_status_error(unknown).reason_code(), RUNTIME_SERVICE_ERROR_UNCLASSIFIED);
        let error = host_error_from_status(Status::internal("secret token"));
        assert_eq!(
            error.reason_code(),
            NimiHostErrorReasonCode::RuntimeServiceErrorUnclassified
        );
        assert!(!error.to_string().contains("secret"));
    }

    #[test]
    fn desktop_local_import_retains_only_known_selection_recovery_reasons() {
        for reason in [
            "APP_PACKAGE_SELECTION_INVALID",
            "APP_PACKAGE_POLICY_BLOCKED",
        ] {
            for value in [
                "unsupported-target",
                "native-verification-failed",
                "invalid-package",
                "local-file-unavailable",
                "unknown",
            ] {
                let info = GoogleRpcErrorInfo {
                    reason: reason.to_string(),
                    domain: ERROR_INFO_DOMAIN.to_string(),
                    metadata: HashMap::from([
                        ("local_import_reason".to_string(), value.to_string()),
                        ("private_detail".to_string(), "not-public".to_string()),
                    ]),
                };
                let details = GoogleRpcStatus {
                    code: Code::InvalidArgument as i32,
                    message: String::new(),
                    details: vec![prost_types::Any {
                        type_url: ERROR_INFO_TYPE_URL.to_string(),
                        value: info.encode_to_vec(),
                    }],
                };
                let status = Status::with_details(
                    Code::InvalidArgument,
                    "invalid selection",
                    details.encode_to_vec().into(),
                );
                let expected = if reason == "APP_PACKAGE_SELECTION_INVALID" && value != "unknown" {
                    BTreeMap::from([("local_import_reason".to_string(), value.to_string())])
                } else {
                    BTreeMap::new()
                };
                assert_eq!(desktop_runtime_reason_metadata(&status), expected);
            }
        }
    }

    #[test]
    fn execution_diagnostic_parses_typed_proto_only_and_enforces_strict_validation() {
        // 1. Flat ErrorInfo.metadata with diagnostic_* keys WITHOUT typed Proto Any produces None
        //    (no flat metadata fallback; reason_code mapping still works and private keys never cross).
        let info = GoogleRpcErrorInfo {
            reason: "ARTIFACT_MIME_MISMATCH".to_string(),
            domain: ERROR_INFO_DOMAIN.to_string(),
            metadata: HashMap::from([
                ("diagnostic_layer".to_string(), "custody_or_input".to_string()),
                ("diagnostic_dialect".to_string(), "openai.images".to_string()),
                ("diagnostic_field".to_string(), "inputs[1]".to_string()),
                ("upstream_status".to_string(), "400".to_string()),
                ("upstream_code".to_string(), "invalid_image".to_string()),
                (
                    "upstream_message".to_string(),
                    "declared image/png does not match jpeg bytes".to_string(),
                ),
                ("retryable".to_string(), "false".to_string()),
                ("api_key".to_string(), "sk-secret-token".to_string()),
                ("raw_body".to_string(), "{\"secret\":true}".to_string()),
            ]),
        };
        let flat_details = GoogleRpcStatus {
            code: Code::InvalidArgument as i32,
            message: "private raw error".to_string(),
            details: vec![prost_types::Any {
                type_url: ERROR_INFO_TYPE_URL.to_string(),
                value: info.encode_to_vec(),
            }],
        };
        let flat_status = Status::with_details(
            Code::InvalidArgument,
            "private raw error",
            flat_details.encode_to_vec().into(),
        );
        let flat_error = local_app_error_from_status(flat_status.clone());
        assert_eq!(flat_error.reason_code(), LocalAppReasonCode::ArtifactMimeMismatch);
        assert_eq!(flat_error.reason_code().as_str(), "artifact-mime-mismatch");
        assert!(flat_error.reason_metadata().is_empty());
        assert!(
            flat_error.diagnostic().is_none(),
            "flat ErrorInfo.metadata without typed Proto Any must NOT reconstruct ExecutionDiagnostic"
        );
        assert!(host_error_from_status(flat_status).diagnostic().is_none());

        // 2. Typed protobuf ExecutionDiagnostic Any detail alongside ErrorInfo parses cleanly
        //    with exact field trimming and valid upstream_status bounds (100..=599).
        let typed_proto = ProtoExecutionDiagnostic {
            layer: RejectionLayer::CustodyOrInput as i32,
            dialect: "  openai.images  ".to_string(),
            field: " inputs[1] ".to_string(),
            upstream_status: Some(400),
            upstream_code: " invalid_image ".to_string(),
            upstream_message: " declared image/png does not match jpeg bytes ".to_string(),
            retryable: false,
        };
        let typed_details = GoogleRpcStatus {
            code: Code::InvalidArgument as i32,
            message: "private raw error".to_string(),
            details: vec![
                prost_types::Any {
                    type_url: ERROR_INFO_TYPE_URL.to_string(),
                    value: info.encode_to_vec(),
                },
                prost_types::Any {
                    type_url: EXECUTION_DIAGNOSTIC_TYPE_URL.to_string(),
                    value: typed_proto.encode_to_vec(),
                },
            ],
        };
        let typed_status = Status::with_details(
            Code::InvalidArgument,
            "private raw error",
            typed_details.encode_to_vec().into(),
        );
        let typed_error = local_app_error_from_status(typed_status.clone());
        assert_eq!(typed_error.reason_code(), LocalAppReasonCode::ArtifactMimeMismatch);
        assert_eq!(
            typed_error.diagnostic(),
            Some(&ExecutionDiagnostic {
                layer: "custody_or_input".to_string(),
                dialect: "openai.images".to_string(),
                field: "inputs[1]".to_string(),
                upstream_status: Some(400),
                upstream_code: "invalid_image".to_string(),
                upstream_message: "declared image/png does not match jpeg bytes".to_string(),
                retryable: false,
            })
        );
        assert_eq!(
            host_error_from_status(typed_status).diagnostic(),
            typed_error.diagnostic()
        );

        // 3. Typed protobuf ExecutionDiagnostic with omitted upstream_status and boundary codes 100 / 599 parses cleanly.
        for valid_status in [None, Some(100), Some(599)] {
            let proto_diag = ProtoExecutionDiagnostic {
                layer: RejectionLayer::DialectSurface as i32,
                dialect: "dashscope.image".to_string(),
                field: "inputs".to_string(),
                upstream_status: valid_status,
                upstream_code: "unsupported_mask".to_string(),
                upstream_message: "dialect does not support mask role".to_string(),
                retryable: false,
            };
            let proto_details = GoogleRpcStatus {
                code: Code::InvalidArgument as i32,
                message: String::new(),
                details: vec![prost_types::Any {
                    type_url: EXECUTION_DIAGNOSTIC_TYPE_URL.to_string(),
                    value: proto_diag.encode_to_vec(),
                }],
            };
            let proto_status = Status::with_details(
                Code::InvalidArgument,
                "",
                proto_details.encode_to_vec().into(),
            );
            let extracted =
                execution_diagnostic_from_status(&proto_status).expect("valid proto diagnostic");
            assert_eq!(extracted.layer, "dialect_surface");
            assert_eq!(extracted.upstream_status, valid_status);
            assert_eq!(extracted.upstream_code, "unsupported_mask");
        }

        // 4. Reject invalid upstream_status (0, -1, 99, 600), invalid layer, control chars,
        //    oversized fields, and duplicate ExecutionDiagnostic details.
        for bad_proto in [
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::UpstreamOrEngine as i32,
                upstream_status: Some(99),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::UpstreamOrEngine as i32,
                upstream_status: Some(600),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::UpstreamOrEngine as i32,
                upstream_status: Some(-1),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::UpstreamOrEngine as i32,
                upstream_status: Some(0),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::Unspecified as i32,
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: 99,
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::Transport as i32,
                upstream_message: "line1\nline2".to_string(),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::Transport as i32,
                upstream_message: "x".repeat(257),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::Transport as i32,
                dialect: "d".repeat(129),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::Transport as i32,
                field: "f".repeat(129),
                ..Default::default()
            },
            ProtoExecutionDiagnostic {
                layer: RejectionLayer::Transport as i32,
                upstream_code: "c".repeat(65),
                ..Default::default()
            },
        ] {
            assert!(
                execution_diagnostic_from_proto(bad_proto.clone()).is_none(),
                "invalid proto diagnostic must be rejected: {bad_proto:?}"
            );
            assert!(
                project_execution_diagnostic_proto(bad_proto.clone()).is_err(),
                "project_execution_diagnostic_proto must reject invalid proto: {bad_proto:?}"
            );
            let bad_details = GoogleRpcStatus {
                code: Code::Internal as i32,
                message: String::new(),
                details: vec![prost_types::Any {
                    type_url: EXECUTION_DIAGNOSTIC_TYPE_URL.to_string(),
                    value: bad_proto.encode_to_vec(),
                }],
            };
            let bad_status = Status::with_details(
                Code::Internal,
                "",
                bad_details.encode_to_vec().into(),
            );
            assert!(execution_diagnostic_from_status(&bad_status).is_none());
        }

        // Duplicate ExecutionDiagnostic Any details fail closed.
        let valid_proto = ProtoExecutionDiagnostic {
            layer: RejectionLayer::Transport as i32,
            ..Default::default()
        };
        let dup_details = GoogleRpcStatus {
            code: Code::Unavailable as i32,
            message: String::new(),
            details: vec![
                prost_types::Any {
                    type_url: EXECUTION_DIAGNOSTIC_TYPE_URL.to_string(),
                    value: valid_proto.encode_to_vec(),
                },
                prost_types::Any {
                    type_url: EXECUTION_DIAGNOSTIC_TYPE_URL.to_string(),
                    value: valid_proto.encode_to_vec(),
                },
            ],
        };
        let dup_status = Status::with_details(
            Code::Unavailable,
            "",
            dup_details.encode_to_vec().into(),
        );
        assert!(execution_diagnostic_from_status(&dup_status).is_none());
    }
}
