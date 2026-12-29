use crate::{
    DesktopAccountActionRequest,
    DesktopAccountBeginLoginRequest, DesktopAccountBeginLoginResponse,
    DesktopAccountCompleteLoginRequest, DesktopAccountMutationResponse,
    DesktopAccountProductClientStreamRequest, DesktopAccountProductStreamRequest,
    DesktopAccountProductUnaryRequest, DesktopAccountRealmUnaryRequest,
    DesktopAccountRealmUnaryResponse, DesktopAccountSessionEventReceiver,
    DesktopAccountSessionEventsRequest, DesktopAccountSessionStatus,
    DesktopAccountSessionStatusRequest, DesktopFirstPartyProductError,
    DesktopFirstPartyProductStreamReceiver, DesktopFirstPartyProductUnaryResponse,
    DesktopMachineProductStreamRequest, DesktopMachineProductUnaryRequest, DeveloperModeStatus,
    FixedRuntimeServiceControl, LocalAppTunnelOpenRequest, LocalAppTunnelOpenResult,
    LocalDevelopmentEndRunRequest, LocalDevelopmentLaunchOutcome,
    LocalDevelopmentLaunchRequest, LocalDevelopmentRegistration,
    LocalDevelopmentRegistrationRequest, NimiHostError, ProtectedCarrierError,
    RuntimeServiceActionOutcome,
};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::{Display, Formatter};
use std::future::Future;
use std::pin::Pin;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LocalAppReasonCode {
    AgentBusy,
    AgentTurnNotActive,
    AgentSessionNotFound,
    AgentSessionConflict,
    AgentSessionLedgerInvalid,
    AgentSessionMemoryInvalidated,
    AgentBodyLeaseConflict,
    ActionExecuted,
    ProtectedCarrierRequired,
    RuntimeServiceUnavailable,
    RuntimeServiceUntrusted,
    RuntimeServiceErrorUnclassified,
    RuntimeServiceRepairRequired,
    RuntimeUnauthenticated,
    ProcessReplaced,
    AccountChanged,
    RuntimeRestarted,
    Revoked,
    ProjectChanged,
    PresenceExpired,
    RuntimeAccessDenied,
    AiModelNotFound,
    AiModelNotReady,
    AiProviderUnavailable,
    AiRouteUnsupported,
    AiRouteFallbackDenied,
    AiInputInvalid,
    AiModalityNotSupported,
    AiInputLimitExceeded,
    AiMediaIdempotencyConflict,
    AiMusicRecoveryCapacityExceeded,
    AiOutputInvalid,
    AiStreamBroken,
    AiTextBehaviorUnsupported,
    AiTextBehaviorAmbiguous,
    AiTextOutputIncomplete,
    AiToolCallInvalid,
    AiReasoningContinuityInvalid,
    AiExecutionInterrupted,
    AiContentFilterBlocked,
    AiLocalModelUnavailable,
    AiLocalModelProfileMissing,
    AiLocalServiceUnavailable,
    AiLocalDriverUnavailable,
    AiLocalAssetIncompatible,
    AiLocalAssetSlotMissing,
    AiLocalSelectionNotFound,
    AiLocalCapabilityMismatch,
    AiLocalConfigurationNotConfigured,
    AiProviderAuthFailed,
    AiProviderEndpointForbidden,
    AiProviderInternal,
    AiProviderRateLimited,
    AiAudioInputTooLarge,
    AiJobCapacityExceeded,
    AiProviderTimeout,
    AiRealtimeSessionNotFound,
    AiRealtimeSessionClosed,
    AiMediaSpecInvalid,
    AiMediaOptionUnsupported,
    AiMediaStorageNotConfigured,
    AiMediaStorageAuthFailed,
    AiMediaStorageUnavailable,
    AiMediaStorageOptionUnsupported,
    AiMediaStorageCleanupUnconfirmed,
    AiMediaJobNotFound,
    AiMediaJobNotCancellable,
    AiFaceReferenceMissing,
    AiFaceReferenceAmbiguous,
    AiFaceTargetMissing,
    AiFaceTargetAmbiguous,
    AiVideoDecodeFailed,
    AiVideoEncodeFailed,
    AiVideoSessionOverloaded,
    AiVideoSessionGenerationInvalid,
    AiMediaCodecUnavailable,
    AiLocalExecutionLoadFailed,
    AiLocalExecutionInferenceFailed,
    AiLocalExecutionCanceled,
    AiLocalExecutionProcessCrashed,
    AiLocalExecutionContentMismatch,
    AiLoadoutModelAssetContentMismatch,
    AiLocalExecutionOutOfMemory,
    AiVoiceInputInvalid,
    AiVoiceWorkflowUnsupported,
    AiVoiceAssetNotFound,
    AiVoiceAssetExpired,
    AiVoiceAssetScopeForbidden,
    AiVoiceTargetModelMismatch,
    AiVoiceJobNotFound,
    AiVoiceJobNotCancellable,
    AiConfigInvalid,
    AiConfigRevisionConflict,
    CapabilityCatalogMismatch,
    AiConfigNotFound,
    AiConnectorNotFound,
    AiConnectorDisabled,
    AiConnectorCredentialMissing,
    AiRemoteModelCatalogStale,
    AiConfigPersistenceUnavailable,
    AgentAutonomyRevisionConflict,
    AgentPresentationRevisionConflict,
    AgentConversationContextRevisionConflict,
    AgentLifeSpaceRevisionConflict,
    AgentPresentationAssetTypeInvalid,
    AgentPresentationAssetTooLarge,
    AgentPresentationAssetStructureInvalid,
    AgentPresentationAssetDependencyMissing,
    AgentPresentationAssetIntegrityMismatch,
    AgentPresentationBackendIncompatible,
    AgentPresentationAssetNotValidated,
    SnapshotUnavailable,
    AccessDenied,
    OperationUnsupported,
    OwnerUnavailable,
    CurrentUserDisplayUnavailable,
    OperationUnavailable,
    CapabilityUnavailable,
    InvalidInput,
    SessionInvalid,
    PersonaAccessDenied,
    OwnerAuthorityMissing,
    ContentConflict,
    RealmUnavailable,
    RateLimited,
    UpstreamFailed,
    ContractInvalid,
    RequestTooLarge,
    ResponseTooLarge,
    InvalidPayload,
    InvalidPath,
    NotFound,
    ResourceExhausted,
    AlreadyExists,
    ObjectTooLarge,
    InvalidRange,
    InvalidCursor,
    IntegrityFailure,
    ArtifactUnavailable,
    ArtifactReadFailed,
    ArtifactContentInvalid,
    ExternalExecutorNotFound,
    ExternalExecutorDisabled,
    ExternalExecutorInvalid,
    ExternalExecutorCredentialMissing,
    ExternalExecutorLimitExceeded,
    ArtifactMimeMismatch,
    Canceled,
    /// The call's own deadline elapsed; the protected session stays valid.
    Timeout,
    HostInternalError,
}

impl LocalAppReasonCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AgentBusy => "agent-busy",
            Self::AgentTurnNotActive => "agent-turn-not-active",
            Self::AgentSessionNotFound => "agent-session-not-found",
            Self::AgentSessionConflict => "agent-session-conflict",
            Self::AgentSessionLedgerInvalid => "agent-session-ledger-invalid",
            Self::AgentSessionMemoryInvalidated => "agent-session-memory-invalidated",
            Self::AgentBodyLeaseConflict => "agent-body-lease-conflict",
            Self::ActionExecuted => "action-executed",
            Self::ProtectedCarrierRequired => "protected-carrier-required",
            Self::RuntimeServiceUnavailable => "runtime-service-unavailable",
            Self::RuntimeServiceUntrusted => "runtime-service-untrusted",
            Self::RuntimeServiceErrorUnclassified => "runtime-service-error-unclassified",
            Self::RuntimeServiceRepairRequired => "runtime-service-repair-required",
            Self::RuntimeUnauthenticated => "runtime-unauthenticated",
            Self::ProcessReplaced => "process-replaced",
            Self::AccountChanged => "account-changed",
            Self::RuntimeRestarted => "runtime-restarted",
            Self::Revoked => "revoked",
            Self::ProjectChanged => "project-changed",
            Self::PresenceExpired => "presence-expired",
            Self::RuntimeAccessDenied => "runtime-access-denied",
            Self::AiModelNotFound => "ai-model-not-found",
            Self::AiModelNotReady => "ai-model-not-ready",
            Self::AiProviderUnavailable => "ai-provider-unavailable",
            Self::AiRouteUnsupported => "ai-route-unsupported",
            Self::AiRouteFallbackDenied => "ai-route-fallback-denied",
            Self::AiInputInvalid => "ai-input-invalid",
            Self::AiModalityNotSupported => "ai-modality-not-supported",
            Self::AiInputLimitExceeded => "ai-input-limit-exceeded",
            Self::AiMediaIdempotencyConflict => "ai-media-idempotency-conflict",
            Self::AiMusicRecoveryCapacityExceeded => "ai-music-recovery-capacity-exceeded",
            Self::AiOutputInvalid => "ai-output-invalid",
            Self::AiStreamBroken => "ai-stream-broken",
            Self::AiTextBehaviorUnsupported => "ai-text-behavior-unsupported",
            Self::AiTextBehaviorAmbiguous => "ai-text-behavior-ambiguous",
            Self::AiTextOutputIncomplete => "ai-text-output-incomplete",
            Self::AiToolCallInvalid => "ai-tool-call-invalid",
            Self::AiReasoningContinuityInvalid => "ai-reasoning-continuity-invalid",
            Self::AiExecutionInterrupted => "ai-execution-interrupted",
            Self::AiContentFilterBlocked => "ai-content-filter-blocked",
            Self::AiLocalModelUnavailable => "ai-local-model-unavailable",
            Self::AiLocalModelProfileMissing => "ai-local-model-profile-missing",
            Self::AiLocalServiceUnavailable => "ai-local-service-unavailable",
            Self::AiLocalDriverUnavailable => "ai-local-driver-unavailable",
            Self::AiLocalAssetIncompatible => "ai-local-asset-incompatible",
            Self::AiLocalAssetSlotMissing => "ai-local-asset-slot-missing",
            Self::AiLocalSelectionNotFound => "ai-local-selection-not-found",
            Self::AiLocalCapabilityMismatch => "ai-local-capability-mismatch",
            Self::AiLocalConfigurationNotConfigured => "ai-local-configuration-not-configured",
            Self::AiProviderAuthFailed => "ai-provider-auth-failed",
            Self::AiProviderEndpointForbidden => "ai-provider-endpoint-forbidden",
            Self::AiProviderInternal => "ai-provider-internal",
            Self::AiProviderRateLimited => "ai-provider-rate-limited",
            Self::AiAudioInputTooLarge => "ai-audio-input-too-large",
            Self::AiJobCapacityExceeded => "ai-job-capacity-exceeded",
            Self::AiProviderTimeout => "ai-provider-timeout",
            Self::AiRealtimeSessionNotFound => "ai-realtime-session-not-found",
            Self::AiRealtimeSessionClosed => "ai-realtime-session-closed",
            Self::AiMediaSpecInvalid => "ai-media-spec-invalid",
            Self::AiMediaOptionUnsupported => "ai-media-option-unsupported",
            Self::AiMediaStorageNotConfigured => "ai-media-storage-not-configured",
            Self::AiMediaStorageAuthFailed => "ai-media-storage-auth-failed",
            Self::AiMediaStorageUnavailable => "ai-media-storage-unavailable",
            Self::AiMediaStorageOptionUnsupported => "ai-media-storage-option-unsupported",
            Self::AiMediaStorageCleanupUnconfirmed => "ai-media-storage-cleanup-unconfirmed",
            Self::AiMediaJobNotFound => "ai-media-job-not-found",
            Self::AiMediaJobNotCancellable => "ai-media-job-not-cancellable",
            Self::AiFaceReferenceMissing => "ai-face-reference-missing",
            Self::AiFaceReferenceAmbiguous => "ai-face-reference-ambiguous",
            Self::AiFaceTargetMissing => "ai-face-target-missing",
            Self::AiFaceTargetAmbiguous => "ai-face-target-ambiguous",
            Self::AiVideoDecodeFailed => "ai-video-decode-failed",
            Self::AiVideoEncodeFailed => "ai-video-encode-failed",
            Self::AiVideoSessionOverloaded => "ai-video-session-overloaded",
            Self::AiVideoSessionGenerationInvalid => "ai-video-session-generation-invalid",
            Self::AiMediaCodecUnavailable => "ai-media-codec-unavailable",
            Self::AiLocalExecutionLoadFailed => "ai-local-execution-load-failed",
            Self::AiLocalExecutionInferenceFailed => "ai-local-execution-inference-failed",
            Self::AiLocalExecutionCanceled => "ai-local-execution-canceled",
            Self::AiLocalExecutionProcessCrashed => "ai-local-execution-process-crashed",
            Self::AiLocalExecutionContentMismatch => "ai-local-execution-content-mismatch",
            Self::AiLoadoutModelAssetContentMismatch => "ai-loadout-model-asset-content-mismatch",
            Self::AiLocalExecutionOutOfMemory => "ai-local-execution-out-of-memory",
            Self::AiVoiceInputInvalid => "ai-voice-input-invalid",
            Self::AiVoiceWorkflowUnsupported => "ai-voice-workflow-unsupported",
            Self::AiVoiceAssetNotFound => "ai-voice-asset-not-found",
            Self::AiVoiceAssetExpired => "ai-voice-asset-expired",
            Self::AiVoiceAssetScopeForbidden => "ai-voice-asset-scope-forbidden",
            Self::AiVoiceTargetModelMismatch => "ai-voice-target-model-mismatch",
            Self::AiVoiceJobNotFound => "ai-voice-job-not-found",
            Self::AiVoiceJobNotCancellable => "ai-voice-job-not-cancellable",
            Self::AiConfigInvalid => "ai-config-invalid",
            Self::AiConfigRevisionConflict => "ai-config-revision-conflict",
            Self::CapabilityCatalogMismatch => "capability-catalog-mismatch",
            Self::AiConfigNotFound => "ai-config-not-found",
            Self::AiConnectorNotFound => "ai-connector-not-found",
            Self::AiConnectorDisabled => "ai-connector-disabled",
            Self::AiConnectorCredentialMissing => "ai-connector-credential-missing",
            Self::AiRemoteModelCatalogStale => "ai-remote-model-catalog-stale",
            Self::AiConfigPersistenceUnavailable => "ai-config-persistence-unavailable",
            Self::AgentAutonomyRevisionConflict => "agent-autonomy-revision-conflict",
            Self::AgentPresentationRevisionConflict => "agent-presentation-revision-conflict",
            Self::AgentConversationContextRevisionConflict => {
                "agent-conversation-context-revision-conflict"
            }
            Self::AgentLifeSpaceRevisionConflict => "agent-life-space-revision-conflict",
            Self::AgentPresentationAssetTypeInvalid => "agent-presentation-asset-type-invalid",
            Self::AgentPresentationAssetTooLarge => "agent-presentation-asset-too-large",
            Self::AgentPresentationAssetStructureInvalid => {
                "agent-presentation-asset-structure-invalid"
            }
            Self::AgentPresentationAssetDependencyMissing => {
                "agent-presentation-asset-dependency-missing"
            }
            Self::AgentPresentationAssetIntegrityMismatch => {
                "agent-presentation-asset-integrity-mismatch"
            }
            Self::AgentPresentationBackendIncompatible => "agent-presentation-backend-incompatible",
            Self::AgentPresentationAssetNotValidated => "agent-presentation-asset-not-validated",
            Self::SnapshotUnavailable => "local-app-snapshot-unavailable",
            Self::AccessDenied => "local-app-access-denied",
            Self::OperationUnsupported => "local-app-operation-unsupported",
            Self::OwnerUnavailable => "local-app-owner-unavailable",
            Self::CurrentUserDisplayUnavailable => "current-user-display-unavailable",
            Self::OperationUnavailable => "local-app-operation-unavailable",
            Self::CapabilityUnavailable => "capability-unavailable",
            Self::InvalidInput => "invalid-input",
            Self::SessionInvalid => "session-invalid",
            Self::PersonaAccessDenied => "access-denied",
            Self::OwnerAuthorityMissing => "owner-authority-missing",
            Self::ContentConflict => "content-conflict",
            Self::RealmUnavailable => "realm-unavailable",
            Self::RateLimited => "rate-limited",
            Self::UpstreamFailed => "upstream-failed",
            Self::ContractInvalid => "contract-invalid",
            Self::RequestTooLarge => "request-too-large",
            Self::ResponseTooLarge => "response-too-large",
            Self::InvalidPayload => "invalid-payload",
            Self::InvalidPath => "invalid-path",
            Self::NotFound => "not-found",
            Self::ResourceExhausted => "resource-exhausted",
            Self::AlreadyExists => "already-exists",
            Self::ObjectTooLarge => "object-too-large",
            Self::InvalidRange => "invalid-range",
            Self::InvalidCursor => "invalid-cursor",
            Self::IntegrityFailure => "integrity-failure",
            Self::ArtifactReadFailed => "artifact-read-failed",
            Self::ArtifactContentInvalid => "artifact-content-invalid",
            Self::ExternalExecutorNotFound => "external-executor-not-found",
            Self::ExternalExecutorDisabled => "external-executor-disabled",
            Self::ExternalExecutorInvalid => "external-executor-invalid",
            Self::ExternalExecutorCredentialMissing => "external-executor-credential-missing",
            Self::ExternalExecutorLimitExceeded => "external-executor-limit-exceeded",
            Self::ArtifactUnavailable => "artifact-unavailable",
            Self::ArtifactMimeMismatch => "artifact-mime-mismatch",
            Self::Canceled => "canceled",
            Self::Timeout => "timeout",
            Self::HostInternalError => "host-internal-error",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecutionDiagnostic {
    pub layer: String,
    pub dialect: String,
    pub field: String,
    pub upstream_status: Option<i32>,
    pub upstream_code: String,
    pub upstream_message: String,
    pub retryable: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalAppOperationError {
    reason_code: LocalAppReasonCode,
    runtime_reason_code: Option<&'static str>,
    retryable: bool,
    reason_metadata: BTreeMap<String, String>,
    diagnostic: Option<ExecutionDiagnostic>,
}

impl LocalAppOperationError {
    pub const fn new(reason_code: LocalAppReasonCode, retryable: bool) -> Self {
        Self {
            reason_code,
            runtime_reason_code: None,
            retryable,
            reason_metadata: BTreeMap::new(),
            diagnostic: None,
        }
    }

    pub fn with_reason_metadata(mut self, reason_metadata: BTreeMap<String, String>) -> Self {
        self.reason_metadata = reason_metadata;
        self
    }

    pub fn with_diagnostic(mut self, diagnostic: Option<ExecutionDiagnostic>) -> Self {
        self.diagnostic = diagnostic;
        self
    }

    pub const fn reason_code(&self) -> LocalAppReasonCode {
        self.reason_code
    }

    // Keep the original typed reason separate from the native disposition
    // used to invalidate a session or classify an untyped transport failure.
    pub(crate) fn with_runtime_reason(mut self, reason: Option<&'static str>) -> Self {
        self.runtime_reason_code = reason;
        self
    }

    pub const fn runtime_reason_code(&self) -> Option<&'static str> {
        self.runtime_reason_code
    }

    pub const fn retryable(&self) -> bool {
        self.retryable
    }

    pub const fn reason_metadata(&self) -> &BTreeMap<String, String> {
        &self.reason_metadata
    }

    pub const fn diagnostic(&self) -> Option<&ExecutionDiagnostic> {
        self.diagnostic.as_ref()
    }
}

impl Display for LocalAppOperationError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.reason_code.as_str())
    }
}

impl Error for LocalAppOperationError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LocalAppSessionState {
    Ready,
}

impl LocalAppSessionState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalAppCurrentUserDisplay {
    pub handle: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalAppCurrentUserStatus {
    pub value: Option<LocalAppCurrentUserDisplay>,
    pub reason_code: LocalAppReasonCode,
    pub retryable: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LocalAppFeatureAvailability {
    pub model_settings: bool,
    pub local_agents: bool,
    pub agent_management: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalAppSessionStatus {
    pub features: LocalAppFeatureAvailability,
    pub state: LocalAppSessionState,
    pub reason_code: LocalAppReasonCode,
    pub retryable: bool,
    pub current_user: LocalAppCurrentUserStatus,
}

/// Fresh local carrier view of the Runtime-validated scope on the same
/// transport. The old view stays retired and cannot issue more business RPCs.
pub struct LocalAppSessionRebind {
    pub status: LocalAppSessionStatus,
    pub session: Box<dyn NimiLocalAppSession>,
}

// Omission contributes no JSON bytes. An explicit empty array still counts,
// and explicit null must never become an absent scalar or array.
fn text_field<'de, D, T>(input: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    T::deserialize(input).map(Some)
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalAppTextMessage {
    pub role: String,
    #[serde(default)]
    pub text: String,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub turn_items: Option<Vec<JsonValue>>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub parts: Option<Vec<JsonValue>>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalAppTextTurnRequest {
    /// Total streaming deadline, never part of a text generation spec.
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<i32>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub selection: Option<JsonValue>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub route_policy: Option<String>,
    pub messages: Vec<LocalAppTextMessage>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<i32>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub top_k: Option<i32>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub presence_penalty: Option<f64>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub frequency_penalty: Option<f64>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub stop: Option<Vec<String>>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<JsonValue>>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub tool_choice: Option<JsonValue>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub response_format: Option<JsonValue>,
    #[serde(default, deserialize_with = "text_field", skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<JsonValue>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppScenarioExecuteRequest {
    pub spec: JsonValue,
    /// Caller deadline for this call; absent keeps the carrier's bounded default.
    pub timeout: Option<std::time::Duration>,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppScenarioSubmitRequest {
    pub spec: JsonValue,
    pub timeout_ms: i32,
    pub client_submission_id: String,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppScenarioGetRequest {
    pub job_id: String,
    pub client_submission_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppScenarioCancelRequest {
    pub job_id: String,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppScenarioJobSubscribeRequest {
    pub job_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppScenarioReadArtifactRequest {
    pub artifact_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppScenarioUploadArtifactRequest {
    pub bytes: Vec<u8>,
    pub mime_type: String,
    pub source: Option<LocalAppArtifactUploadSource>,
    pub audio_preparation: Option<LocalAppCanonicalAudioPreparation>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum LocalAppArtifactUploadSource {
    #[serde(rename = "app-asset")]
    AppAsset {
        #[serde(rename = "relativePath")]
        relative_path: String,
    },
    #[serde(rename = "artifact")]
    Artifact {
        #[serde(rename = "artifactId")]
        artifact_id: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalAppCanonicalAudioPreparation {
    pub profile: String,
    pub target_sample_rate_hz: Option<u32>,
    pub channel_mode: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppScenarioListVoiceAssetsRequest {
    pub page_size: i32,
    pub page_token: String,
}

pub type LocalAppScenarioStreamReceiver =
    tokio::sync::mpsc::Receiver<Result<JsonValue, LocalAppOperationError>>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppStorageReadRequest {
    pub relative_path: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppStorageWriteRequest {
    pub relative_path: String,
    pub value: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppStorageRemoveRequest {
    pub relative_path: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppStorageDocument {
    pub value: JsonValue,
    pub size_bytes: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppStorageRemoveResult {
    pub removed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetRecord {
    pub relative_path: String,
    pub media_type: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetStatRequest {
    pub relative_path: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppAssetListRequest {
    pub prefix: String,
    pub cursor: String,
    pub page_size: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetListResult {
    pub assets: Vec<LocalAppAssetRecord>,
    pub next_cursor: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetWriteRequest {
    pub relative_path: String,
    pub media_type: String,
    pub overwrite: bool,
    pub expected_sha256: Option<String>,
}

pub type LocalAppAssetWriteReceiver = tokio::sync::mpsc::Receiver<Vec<u8>>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetReadRequest {
    pub relative_path: String,
    pub offset: Option<i64>,
    pub length: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetRange {
    pub offset: i64,
    pub length: i64,
    pub total_size: i64,
}

pub type LocalAppAssetReadReceiver =
    tokio::sync::mpsc::Receiver<Result<Vec<u8>, LocalAppOperationError>>;

pub struct LocalAppAssetReadResult {
    pub asset: LocalAppAssetRecord,
    pub range: LocalAppAssetRange,
    pub body: LocalAppAssetReadReceiver,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetRemoveRequest {
    pub relative_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetRemoveResult {
    pub removed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetMoveRequest {
    pub from_relative_path: String,
    pub to_relative_path: String,
    pub overwrite: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetRevealRequest {
    pub relative_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetRevealTarget {
    pub asset: LocalAppAssetRecord,
    pub absolute_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAssetAdoptRequest {
    pub artifact_id: String,
    pub relative_path: String,
    pub overwrite: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppWorldCoreListRequest {
    pub take: Option<u32>,
    pub visibility: Option<String>,
    pub q: Option<String>,
    pub after_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCoreCreateRequest {
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCoreGetRequest {
    pub world_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCoreReplaceRequest {
    pub world_id: String,
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCharacterListRequest {
    pub world_id: String,
    pub visibility: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCharacterGetRequest {
    pub character_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCharacterCreateRequest {
    pub world_id: String,
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldCharacterReplaceRequest {
    pub character_id: String,
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldEntityListRequest {
    pub world_id: String,
    pub kind: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldEntityGetRequest {
    pub entity_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldEntityCreateRequest {
    pub world_id: String,
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldRelationshipListRequest {
    pub world_id: String,
    pub entity_id: Option<String>,
    pub source_entity_id: Option<String>,
    pub target_entity_id: Option<String>,
    pub r#type: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppWorldRelationshipGetRequest {
    pub relationship_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppPersonaCharacterListOwnedRequest {
    pub world_id: Option<String>,
    pub visibility: Option<String>,
    pub after_id: Option<String>,
    pub take: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppPersonaCharacterGetOwnedRequest {
    pub persona_character_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppPersonaCharacterCreateRequest {
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppPersonaCharacterReplaceRequest {
    pub persona_character_id: String,
    pub body: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppPersonaCharacterDeleteRequest {
    pub persona_character_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentReference {
    pub agent_handle: String,
    pub agent_binding: String,
    pub activity_agent_ref: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationOpenRequest {
    pub agent_handle: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationOpenResult {
    pub conversation_anchor_id: String,
    pub active_turn_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationSendRequest {
    pub retry_of_turn_id: Option<String>,
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub request_id: String,
    pub parts: Vec<LocalAppConversationInputPart>,
    pub quote: Option<LocalAppConversationQuoteInput>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationQuoteInput {
    pub source_message_id: String,
    pub format: String,
    pub start_byte: u32,
    pub end_byte: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAppConversationQuote {
    pub source_message_id: String,
    pub source_role: LocalAppConversationMessageRole,
    pub source_partial: bool,
    pub format: String,
    pub start_byte: u32,
    pub end_byte: u32,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationMessageReadRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub message_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAppConversationMessageWindow {
    pub messages: Vec<LocalAppConversationMessage>,
    pub turns: Vec<JsonValue>,
    pub actions: Vec<JsonValue>,
    pub voices: Vec<JsonValue>,
    pub truncated_before: bool,
    pub truncated_after: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationMessageReadResult {
    pub conversation_anchor_id: String,
    pub read_watermark: u64,
    pub message: LocalAppConversationMessage,
    pub quote_text: Option<String>,
    pub quote_format: Option<String>,
    pub window: LocalAppConversationMessageWindow,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LocalAppConversationInputPart {
    Text(String),
    ArtifactRef(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationSendResult {
    pub turn_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationAttachmentUploadRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub mime_type: String,
    pub display_name: Option<String>,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationAttachmentUploadResult {
    pub artifact_id: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationArtifactReadRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub artifact_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationArtifactReadResult {
    pub artifact_id: String,
    pub bytes: Vec<u8>,
    pub mime_type: String,
    pub byte_length: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationVoiceTranscriptionRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub request_id: String,
    pub mime_type: String,
    pub audio_bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationVoiceTranscriptionResult {
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationVoiceRenderRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub message_id: String,
    pub request_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppConversationVoiceRenderResult {
    pub voice: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationInterruptRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub expected_turn_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationInterruptResult {
    pub turn_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationSubscribeRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationSnapshotRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppDisplayRequest {
    pub action: String,
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub receiver_ref: String,
    pub request_id: String,
    pub quiet: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppDisplayReceive {
    pub action: String,
    pub display_id: String,
    pub material: String,
    pub offset: u32,
    pub voice_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppEmbodimentSnapshotRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppEmbodimentSubscribeRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub after_sequence: u64,
}

/// Exact protobuf timestamp carried for App activity time bounds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalAppActivityTimestamp {
    pub seconds: i64,
    pub nanos: i32,
}

/// App activity publication. `kind` is `activity` or `todo`; `todo_state` is
/// `open`, `completed`, or `cancelled`. Unknown values are rejected before
/// transport; every other content rule belongs to the Runtime owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppActivityPutRequest {
    pub key: String,
    pub revision: u64,
    pub kind: String,
    pub todo_state: Option<String>,
    pub attention: bool,
    pub title: String,
    pub summary: Option<String>,
    pub object_ref: Option<String>,
    pub activity_type: String,
    pub data_json: Option<String>,
    pub occurred_at_seconds: i64,
    pub occurred_at_nanos: i32,
    pub agent_handle: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppActivityListRequest {
    pub source_ref: Option<String>,
    pub kind: Option<String>,
    pub todo_states: Vec<String>,
    pub agent_ref: Option<String>,
    pub occurred_after: Option<LocalAppActivityTimestamp>,
    pub occurred_before: Option<LocalAppActivityTimestamp>,
    pub page_size: u32,
    pub page_token: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalAppActivitySubscribeRequest {
    pub after_change_seq: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppActivityMarkReadRequest {
    pub activity_id: String,
    pub displayed_revision: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppActivityOpenRequest {
    pub activity_id: String,
}

/// Source-App confirmation of one delivered open request. `completion` is
/// `opened` or `object-unavailable`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppActivityOpenRequestCompleteRequest {
    pub delivery_id: String,
    pub completion: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentHandleRequest {
    pub agent_handle: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentPresentationAssetReadRequest {
    pub agent_handle: String,
    pub asset_ref: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentMemoryInspectRequest {
    pub agent_handle: String,
    pub limit: u32,
    pub page_token: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentManagerSnapshotRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppSharedAgentAIConfigOverwriteRequest {
    pub expected_revision: String,
    pub capabilities: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppSharedAgentAIConfigLocalOptionsRequest {
    pub kind: String,
    pub capability_contract: String,
    pub connector_ref: String,
    pub executor_ref: String,
    pub search: String,
    pub refresh_live: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAIConfigOverwriteRequest {
    pub slot_id: Option<String>,
    pub expected_revision: String,
    pub capabilities: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAIConfigLocalOptionsRequest {
    pub kind: String,
    pub capability_contract: String,
    pub connector_ref: String,
    pub executor_ref: String,
    pub search: String,
    pub refresh_live: bool,
    pub slot_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAIConfigSeedRequest {
    pub slots: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAIConfigDeleteSlotRequest {
    pub slot_id: String,
    pub expected_revision: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAgentUpdateAutonomyRequest {
    pub agent_handle: String,
    pub expected_autonomy_revision: u64,
    pub intent: JsonValue,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAgentUpdateConversationContextRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub expected_context_revision: u64,
    pub first_turn_sequence: u64,
    pub omit_supplemental_context: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationFollowUpCancelRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: String,
    pub task_id: String,
    pub expected_revision: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAgentPresentationAssetInput {
    pub role: String,
    pub file_name: String,
    pub media_type: String,
    pub content: Vec<u8>,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAgentCommitPresentationRequest {
    pub agent_handle: String,
    pub expected_presentation_revision: u64,
    pub intent: JsonValue,
    pub imported_assets: Vec<LocalAppAgentPresentationAssetInput>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentMemoryCorrectRequest {
    pub agent_handle: String,
    pub memory_id: String,
    pub corrected_content: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentMemoryForgetRequest {
    pub agent_handle: String,
    pub memory_ids: Vec<String>,
    pub confirmed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentMemorySwitchRequest {
    pub agent_handle: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentMemoryDeleteRequest {
    pub agent_handle: String,
    pub confirmed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalAppConversationMessageRole {
    App,
    User,
    Assistant,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAppConversationMessage {
    pub partial: bool,
    pub message_id: String,
    pub turn_id: String,
    pub role: LocalAppConversationMessageRole,
    pub parts: JsonValue,
    pub quote: Option<LocalAppConversationQuote>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationSnapshot {
    pub state: JsonValue,
    pub conversation_anchor_id: String,
    pub through_sequence: u64,
    pub turns: Vec<JsonValue>,
    pub messages: Vec<LocalAppConversationMessage>,
    pub actions: Vec<JsonValue>,
    pub voices: Vec<JsonValue>,
    pub truncated_before: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppConversationEvent {
    pub conversation_anchor_id: String,
    pub sequence: u64,
    pub event: LocalAppConversationEventKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LocalAppConversationEventKind {
    StateChanged {
        state: JsonValue,
    },
    TurnAccepted {
        request_id: Option<String>,
        origin: String,
        turn_id: String,
    },
    TurnStarted {
        turn_id: String,
    },
    TextDelta {
        turn_id: String,
        delta: String,
    },
    ReasoningStatus {
        turn_id: String,
        state: String,
    },
    LiveAction {
        turn_id: String,
        action: JsonValue,
    },
    LiveTool {
        turn_id: String,
        tool: JsonValue,
    },
    MessageCommitted {
        turn_id: String,
        message: JsonValue,
    },
    ActionPlanned {
        turn_id: String,
        action: JsonValue,
    },
    ActionStarted {
        turn_id: String,
        action: JsonValue,
    },
    ArtifactReady {
        turn_id: String,
        action_id: String,
        capability_contract: String,
        projection_message_id: String,
        artifact_id: String,
    },
    ActionCompleted {
        turn_id: String,
        action: JsonValue,
    },
    ActionFailed {
        turn_id: String,
        action: JsonValue,
    },
    VoiceReady {
        turn_id: String,
        voice: JsonValue,
    },
    VoiceFailed {
        turn_id: String,
        voice: JsonValue,
    },
    TurnCompleted {
        turn_id: String,
        terminal_reason: String,
        reason_code: Option<String>,
        message: Option<String>,
    },
    TurnFailed {
        turn_id: String,
        reason_code: String,
        message: Option<String>,
    },
    TurnInterrupted {
        turn_id: String,
        reason: String,
    },
}

pub type LocalAppConversationSubscriptionReceiver =
    tokio::sync::mpsc::Receiver<Result<LocalAppConversationEvent, LocalAppOperationError>>;

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAiRealtimeOpenRequest {
    pub interaction_mode: String,
    pub input_audio: JsonValue,
    pub audio_output_enabled: bool,
    pub turn_detection: String,
    pub initial_instruction: String,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[derive(Clone)]
pub struct LocalAppVisualSessionOpenRequest {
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

#[derive(Clone)]
pub struct LocalAppVisualSessionAppendRequest {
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

#[derive(Clone)]
pub struct LocalAppVisualSessionInterruptRequest {
    pub visual_session_id: String,
    pub generation: String,
}

#[derive(Clone)]
pub struct LocalAppVisualSessionCloseRequest {
    pub visual_session_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppVideoSessionOpenRequest {
    pub reference_image_artifact_id: String,
    pub width: u32,
    pub height: u32,
    pub pixel_format: String,
    pub selection: Option<JsonValue>,
    pub route_policy: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppVideoSessionScopeRequest {
    pub video_session_id: String,
    pub generation: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppVideoSessionFrameRequest {
    pub video_session_id: String,
    pub generation: u64,
    pub sequence: u64,
    pub timestamp_us: u64,
    pub frame_base64: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAiRealtimeAppendInputRequest {
    pub realtime_session_id: String,
    pub generation: u64,
    pub input: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAiRealtimeOwnerControlRequest {
    pub realtime_session_id: String,
    pub generation: u64,
    pub request_id: String,
    pub control: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAiRealtimeSessionRequest {
    pub realtime_session_id: String,
    pub generation: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAiRealtimeOutputInterruptRequest {
    pub realtime_session_id: String,
    pub generation: u64,
    pub output_track_id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAgentRealtimeOpenRequest {
    pub agent_handle: String,
    pub conversation_anchor_id: Option<String>,
    pub input_audio: JsonValue,
    pub turn_detection: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppAgentRealtimeAppendInputRequest {
    pub agent_handle: String,
    pub realtime_session_id: String,
    pub generation: u64,
    pub input: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentRealtimeSessionRequest {
    pub agent_handle: String,
    pub realtime_session_id: String,
    pub generation: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppAgentRealtimeOutputInterruptRequest {
    pub agent_handle: String,
    pub realtime_session_id: String,
    pub generation: u64,
    pub output_track_id: String,
    pub interrupt_agent_turn: bool,
}

pub type LocalAppRealtimeSubscriptionReceiver =
    tokio::sync::mpsc::Receiver<Result<JsonValue, LocalAppOperationError>>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppRealmChatListRequest {
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalAppRealmRealtimeOpenRequest;

#[derive(Clone, Debug, PartialEq)]
pub struct LocalAppRealmRealtimeSubscribeRequest {
    pub channel_id: String,
    pub target: JsonValue,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppRealmRealtimeAckRequest {
    pub channel_id: String,
    pub subscription_id: String,
    pub cursor: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppRealmRealtimeSubscriptionRequest {
    pub channel_id: String,
    pub subscription_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalAppRealmRealtimeChannelRequest {
    pub channel_id: String,
}

/// Opaque host-only handle for one connection-bound protected Desktop session.
/// The handle carries only explicit typed operations and cannot proxy an
/// arbitrary method id, request bytes, endpoint, or portable credential.
pub trait NimiDesktopControl: Send + Sync {
    /// Exact version of an admitted immutable production Runtime peer. Source
    /// and unadmitted builds carry no release version.
    fn runtime_release_version(&self) -> Option<String> {
        None
    }
    /// Invalidates only the carrier cache entry owned by this exact
    /// connection-bound control. Implementations without a shared transport
    /// cache may keep the default no-op.
    fn invalidate_cached_transport(&self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(async {})
    }

    /// The typed service mode read when this control's verified channel
    /// opened (runtime.protected-session r034).
    fn runtime_service_mode(&self) -> crate::RuntimeServiceMode {
        crate::RuntimeServiceMode::Ordinary
    }

    /// Confirms the Runtime behind a cached control still serves. Ordinary
    /// controls use the bounded developer-mode roundtrip; a maintenance
    /// control answers only its maintenance surface and re-reads the typed
    /// service mode instead.
    fn verify_runtime_serving(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async move { self.get_developer_mode_status().await.map(|_| ()) })
    }

    #[cfg(target_os = "macos")]
    fn import_selected_model_file(
        &self,
        _path: std::path::PathBuf,
    ) -> Pin<Box<dyn Future<Output = Result<DesktopFirstPartyProductUnaryResponse, DesktopFirstPartyProductError>> + Send + '_>> {
        Box::pin(async { Err(DesktopFirstPartyProductError::new("protected-carrier-required", false)) })
    }

    fn invoke_machine_product_unary(
        &self,
        request: DesktopMachineProductUnaryRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductUnaryResponse,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn open_machine_product_stream(
        &self,
        request: DesktopMachineProductStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductStreamReceiver,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn invoke_account_product_unary(
        &self,
        request: DesktopAccountProductUnaryRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductUnaryResponse,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn open_account_product_stream(
        &self,
        request: DesktopAccountProductStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductStreamReceiver,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn invoke_account_product_client_stream(
        &self,
        request: DesktopAccountProductClientStreamRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        DesktopFirstPartyProductUnaryResponse,
                        DesktopFirstPartyProductError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn request_runtime_service_stop(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<RuntimeServiceActionOutcome, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    >;

    fn request_runtime_service_restart(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<RuntimeServiceActionOutcome, ProtectedCarrierError>>
                + Send
                + '_,
        >,
    >;

    fn get_account_session_status(
        &self,
        request: DesktopAccountSessionStatusRequest,
    ) -> Pin<Box<dyn Future<Output = Result<DesktopAccountSessionStatus, NimiHostError>> + Send + '_>>;

    fn open_account_session_events(
        &self,
        request: DesktopAccountSessionEventsRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<DesktopAccountSessionEventReceiver, NimiHostError>>
                + Send
                + '_,
        >,
    >;

    fn begin_account_login(
        &self,
        request: DesktopAccountBeginLoginRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<DesktopAccountBeginLoginResponse, NimiHostError>>
                + Send
                + '_,
        >,
    >;

    fn complete_account_login(
        &self,
        request: DesktopAccountCompleteLoginRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    >;

    fn invoke_account_realm_unary(
        &self,
        request: DesktopAccountRealmUnaryRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<DesktopAccountRealmUnaryResponse, NimiHostError>>
                + Send
                + '_,
        >,
    >;

    fn logout_account(
        &self,
        request: DesktopAccountActionRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    >;

    fn switch_account(
        &self,
        request: DesktopAccountActionRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<DesktopAccountMutationResponse, NimiHostError>> + Send + '_>,
    >;

    fn get_developer_mode_status(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<DeveloperModeStatus, NimiHostError>> + Send + '_>>;

    fn set_developer_mode(
        &self,
        enabled: bool,
    ) -> Pin<Box<dyn Future<Output = Result<DeveloperModeStatus, NimiHostError>> + Send + '_>>;

    fn register_local_development_project(
        &self,
        request: LocalDevelopmentRegistrationRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalDevelopmentRegistration, NimiHostError>> + Send + '_>,
    >;

    fn list_local_development_registrations(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<LocalDevelopmentRegistration>, NimiHostError>>
                + Send
                + '_,
        >,
    >;

    fn remove_local_development_registration(
        &self,
        registration_handle: [u8; 32],
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>>;

    fn launch_local_development_host(
        &self,
        request: LocalDevelopmentLaunchRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalDevelopmentLaunchOutcome, NimiHostError>> + Send + '_>,
    >;

    fn local_development_run_access(
        &self,
        _request: crate::LocalDevelopmentRunAccessRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<crate::LocalDevelopmentRunAccess, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }

    fn local_development_host_status(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(bool, Option<u32>), NimiHostError>;

    fn focus_local_development_host(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(), NimiHostError>;

    fn terminate_local_development_host(
        &self,
        supervisor_run_id: [u8; 32],
    ) -> Result<(), NimiHostError>;

    fn end_local_development_run(
        &self,
        request: LocalDevelopmentEndRunRequest,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>>;

    fn connect_local_development_web_peer(
        &self,
        _request: crate::LocalDevelopmentWebPeerConnectRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<crate::LocalDevelopmentWebPeerConnectOutcome, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }

    fn disconnect_local_development_web_peers(
        &self,
        _request: crate::LocalDevelopmentWebPeersDisconnectRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        crate::LocalDevelopmentWebPeersDisconnectOutcome,
                        NimiHostError,
                    >,
                > + Send
                + '_,
        >,
    > {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }

    fn launch_installed_app(
        &self,
        _selector: Vec<u8>,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<crate::InstalledAppLaunchOutcome, NimiHostError>>
                + Send
                + '_,
        >,
    > {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }
    fn installed_app_run_access(
        &self,
        _launch_id: [u8; 32],
    ) -> Pin<
        Box<dyn Future<Output = Result<crate::InstalledAppRunAccess, NimiHostError>> + Send + '_>,
    > {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }
    fn complete_app_uninstall(
        &self,
        _job_id: Vec<u8>,
        _selector: Vec<u8>,
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }

    fn end_installed_app_run(
        &self,
        _launch_id: [u8; 32],
    ) -> Pin<Box<dyn Future<Output = Result<(), NimiHostError>> + Send + '_>> {
        Box::pin(async {
            Err(NimiHostError::new(
                crate::NimiHostErrorReasonCode::LocalAppOperationUnavailable,
                false,
            ))
        })
    }
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-044
/// Connection-bound third-party Local App session. These exact typed methods
/// are the complete public carrier surface for the 0K checkpoint.
pub trait NimiLocalAppSession: Send + Sync {
    /// Only an unbound initial transport may retry its bootstrap after login.
    /// A session that has ever bound requires explicit Host rebind instead.
    fn can_retry_initial_bootstrap(&self) -> bool {
        false
    }
    fn session_status(
        &self,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppSessionStatus, LocalAppOperationError>> + Send + '_>,
    >;

    /// Extends the same live Runtime-private technical scope on the exact
    /// current protected host connection. It never installs a replacement.
    fn renew_technical_session(
        &self,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppSessionStatus, LocalAppOperationError>> + Send + '_>,
    >;

    /// Resolves when the existing protected scope ends. Dropping the future cancels the wait.
    fn wait_for_session_end(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), LocalAppOperationError>> + Send + '_>>;

    /// Explicit Host lifecycle rebind after old business resources are fenced.
    /// The Runtime revalidates the still-verified Host; callers provide no
    /// credential or selector and receive no authority material.
    fn rebind_technical_session(
        &self,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppSessionRebind, LocalAppOperationError>> + Send + '_>,
    > {
        Box::pin(async {
            Err(LocalAppOperationError::new(
                LocalAppReasonCode::OperationUnavailable,
                false,
            ))
        })
    }

    fn stream_text_turn(
        &self,
        request: LocalAppTextTurnRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppScenarioStreamReceiver, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn execute_scenario(
        &self,
        request: LocalAppScenarioExecuteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn submit_scenario_job(
        &self,
        request: LocalAppScenarioSubmitRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn get_scenario_job(
        &self,
        request: LocalAppScenarioGetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn subscribe_scenario_job(
        &self,
        request: LocalAppScenarioJobSubscribeRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppScenarioStreamReceiver, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn cancel_scenario_job(
        &self,
        request: LocalAppScenarioCancelRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn read_scenario_artifact(
        &self,
        request: LocalAppScenarioReadArtifactRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn upload_scenario_artifact_stream(
        &self, mime_type: String, body: LocalAppAssetWriteReceiver,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn upload_scenario_artifact(
        &self,
        request: LocalAppScenarioUploadArtifactRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn list_scenario_voice_assets(
        &self,
        request: LocalAppScenarioListVoiceAssetsRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn delete_scenario_voice_asset(
        &self,
        voice_asset_id: String,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn app_ai_config_get(
        &self, query: Option<JsonValue>,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn app_ai_config_overwrite(
        &self,
        request: LocalAppAIConfigOverwriteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn app_ai_config_local_options(
        &self,
        request: LocalAppAIConfigLocalOptionsRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn seed_ai_config_from_account_default(
        &self,
        request: LocalAppAIConfigSeedRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn delete_ai_config_slot(
        &self,
        request: LocalAppAIConfigDeleteSlotRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_core_list(
        &self,
        request: LocalAppWorldCoreListRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_core_create(
        &self,
        request: LocalAppWorldCoreCreateRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_creation_eligibility_get(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_core_get(
        &self,
        request: LocalAppWorldCoreGetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_core_replace(
        &self,
        request: LocalAppWorldCoreReplaceRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_character_list(
        &self,
        request: LocalAppWorldCharacterListRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_character_get(
        &self,
        request: LocalAppWorldCharacterGetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_character_create(
        &self,
        request: LocalAppWorldCharacterCreateRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_character_replace(
        &self,
        request: LocalAppWorldCharacterReplaceRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_entity_list(
        &self,
        request: LocalAppWorldEntityListRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_entity_get(
        &self,
        request: LocalAppWorldEntityGetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_entity_create(
        &self,
        request: LocalAppWorldEntityCreateRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_relationship_list(
        &self,
        request: LocalAppWorldRelationshipListRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_world_relationship_get(
        &self,
        request: LocalAppWorldRelationshipGetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_persona_character_list_owned(
        &self,
        request: LocalAppPersonaCharacterListOwnedRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_persona_character_get_owned(
        &self,
        request: LocalAppPersonaCharacterGetOwnedRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_persona_character_create(
        &self,
        request: LocalAppPersonaCharacterCreateRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_persona_character_replace(
        &self,
        request: LocalAppPersonaCharacterReplaceRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_persona_character_delete(
        &self,
        request: LocalAppPersonaCharacterDeleteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn storage_read_json(
        &self,
        request: LocalAppStorageReadRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppStorageDocument, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_write_json(
        &self,
        request: LocalAppStorageWriteRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppStorageDocument, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_remove_json(
        &self,
        request: LocalAppStorageRemoveRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppStorageRemoveResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_asset_stat(
        &self,
        request: LocalAppAssetStatRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppAssetRecord, LocalAppOperationError>> + Send + '_>,
    >;

    fn storage_asset_list(
        &self,
        request: LocalAppAssetListRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppAssetListResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_asset_write(
        &self,
        request: LocalAppAssetWriteRequest,
        body: LocalAppAssetWriteReceiver,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppAssetRecord, LocalAppOperationError>> + Send + '_>,
    >;

    fn storage_asset_read(
        &self,
        request: LocalAppAssetReadRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppAssetReadResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_asset_remove(
        &self,
        request: LocalAppAssetRemoveRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppAssetRemoveResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_asset_move(
        &self,
        request: LocalAppAssetMoveRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppAssetRecord, LocalAppOperationError>> + Send + '_>,
    >;

    fn storage_asset_reveal(
        &self,
        request: LocalAppAssetRevealRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppAssetRevealTarget, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn storage_asset_adopt(
        &self,
        request: LocalAppAssetAdoptRequest,
    ) -> Pin<
        Box<dyn Future<Output = Result<LocalAppAssetRecord, LocalAppOperationError>> + Send + '_>,
    >;

    fn character_source_list(&self, input: JsonValue) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn character_source_connect(&self, input: JsonValue) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn persona_media_store(&self, input: JsonValue) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn persona_media_inspect(&self, input: JsonValue) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn persona_media_access(&self, input: JsonValue) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn persona_readiness(&self, input: JsonValue) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_introduction_get(
        &self,
        request: LocalAppAgentHandleRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_reference_list(
        &self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<LocalAppAgentReference>, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn agent_life_space_snapshot(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_life_space_update(
        &self,
        request: crate::ParsedAgentLifeSpaceUpdateInput,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_reference_list(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_start(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_get(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_status(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_tool_calls_list(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_tool_result_submit(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_cancel(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn agent_work_subscribe(
        &self,
        request: JsonValue,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;
    fn integration_list_catalog(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_list_connections(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_invoke(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_get_call(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_list_calls(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_cancel_call(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_register_provider(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_unregister_provider(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_poll_provider(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_complete_provider(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_get_management(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_put_connection(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_remove_connection(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_set_permission(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_start_connection_setup(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_get_connection_setup(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_submit_connection_setup(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn integration_cancel_connection_setup(
        &self,
        request: JsonValue,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn conversation_open(
        &self,
        request: LocalAppConversationOpenRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppConversationOpenResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn conversation_send_turn(
        &self,
        request: LocalAppConversationSendRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppConversationSendResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn conversation_attachment_upload(
        &self,
        request: LocalAppConversationAttachmentUploadRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        LocalAppConversationAttachmentUploadResult,
                        LocalAppOperationError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn conversation_artifact_read(
        &self,
        request: LocalAppConversationArtifactReadRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppConversationArtifactReadResult, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn conversation_voice_transcribe(
        &self,
        request: LocalAppConversationVoiceTranscriptionRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        LocalAppConversationVoiceTranscriptionResult,
                        LocalAppOperationError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn conversation_voice_render(
        &self,
        request: LocalAppConversationVoiceRenderRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppConversationVoiceRenderResult, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn conversation_interrupt_turn(
        &self,
        request: LocalAppConversationInterruptRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppConversationInterruptResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn conversation_subscribe(
        &self,
        request: LocalAppConversationSubscribeRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<
                        LocalAppConversationSubscriptionReceiver,
                        LocalAppOperationError,
                    >,
                > + Send
                + '_,
        >,
    >;

    fn conversation_snapshot(
        &self,
        request: LocalAppConversationSnapshotRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppConversationSnapshot, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    fn conversation_message_read(
        &self,
        request: LocalAppConversationMessageReadRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppConversationMessageReadResult, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn display_request(
        &self,
        request: LocalAppDisplayRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn display_receive(
        &self,
        request: LocalAppDisplayReceive,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn embodiment_snapshot(
        &self,
        request: LocalAppEmbodimentSnapshotRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn embodiment_subscribe(
        &self,
        request: LocalAppEmbodimentSubscribeRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn activity_put(
        &self,
        request: LocalAppActivityPutRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn activity_list(
        &self,
        request: LocalAppActivityListRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn activity_subscribe(
        &self,
        request: LocalAppActivitySubscribeRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn activity_mark_read(
        &self,
        request: LocalAppActivityMarkReadRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    /// Opens the Runtime source-open stream. Its first item may carry the
    /// Host-private open request id; callers consume it for the Desktop
    /// launch and never forward it to renderer code.
    fn activity_open(
        &self,
        request: LocalAppActivityOpenRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn activity_open_requests_subscribe(
        &self,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn activity_open_request_complete(
        &self,
        request: LocalAppActivityOpenRequestCompleteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn ai_realtime_open(
        &self,
        request: LocalAppAiRealtimeOpenRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn visual_session_open(
        &self,
        request: LocalAppVisualSessionOpenRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn visual_session_append(
        &self,
        request: LocalAppVisualSessionAppendRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn visual_session_interrupt(
        &self,
        request: LocalAppVisualSessionInterruptRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn visual_session_wait_for_end(
        &self, visual_session_id: String,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn visual_session_close(
        &self,
        request: LocalAppVisualSessionCloseRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn video_session_open(
        &self,
        request: LocalAppVideoSessionOpenRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn video_session_submit(
        &self,
        request: LocalAppVideoSessionFrameRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn video_session_read(
        &self,
        request: LocalAppVideoSessionScopeRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;
    fn video_session_close(
        &self,
        request: LocalAppVideoSessionScopeRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_chat_list(
        &self,
        request: LocalAppRealmChatListRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_realtime_open(
        &self,
        request: LocalAppRealmRealtimeOpenRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_realtime_subscribe(
        &self,
        request: LocalAppRealmRealtimeSubscribeRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn realm_realtime_ack(
        &self,
        request: LocalAppRealmRealtimeAckRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_realtime_subscription_close(
        &self,
        request: LocalAppRealmRealtimeSubscriptionRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn realm_realtime_channel_close(
        &self,
        request: LocalAppRealmRealtimeChannelRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn ai_realtime_append_input(
        &self,
        request: LocalAppAiRealtimeAppendInputRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn ai_realtime_submit_owner_control(
        &self,
        request: LocalAppAiRealtimeOwnerControlRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn ai_realtime_subscribe(
        &self,
        request: LocalAppAiRealtimeSessionRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn ai_realtime_interrupt_output(
        &self,
        request: LocalAppAiRealtimeOutputInterruptRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn ai_realtime_close(
        &self,
        request: LocalAppAiRealtimeSessionRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_realtime_open(
        &self,
        request: LocalAppAgentRealtimeOpenRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_realtime_append_input(
        &self,
        request: LocalAppAgentRealtimeAppendInputRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_realtime_subscribe(
        &self,
        request: LocalAppAgentRealtimeSessionRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppRealtimeSubscriptionReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    fn agent_realtime_status(
        &self,
        request: LocalAppAgentRealtimeSessionRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_realtime_interrupt_output(
        &self,
        request: LocalAppAgentRealtimeOutputInterruptRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_realtime_close(
        &self,
        request: LocalAppAgentRealtimeSessionRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn shared_agent_ai_config_get(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn shared_agent_ai_config_overwrite(
        &self,
        request: LocalAppSharedAgentAIConfigOverwriteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn shared_agent_ai_config_local_options(
        &self,
        request: LocalAppSharedAgentAIConfigLocalOptionsRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_manager_snapshot(
        &self,
        request: LocalAppAgentManagerSnapshotRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_autonomy_snapshot(
        &self,
        request: LocalAppAgentHandleRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_update_autonomy(
        &self,
        request: LocalAppAgentUpdateAutonomyRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn conversation_follow_up_cancel(
        &self,
        request: LocalAppConversationFollowUpCancelRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_update_conversation_context(
        &self,
        request: LocalAppAgentUpdateConversationContextRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_presentation_snapshot(
        &self,
        request: LocalAppAgentHandleRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_presentation_read_asset(
        &self,
        request: LocalAppAgentPresentationAssetReadRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_commit_presentation(
        &self,
        request: LocalAppAgentCommitPresentationRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_memory_inspect(
        &self,
        request: LocalAppAgentMemoryInspectRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_memory_correct(
        &self,
        request: LocalAppAgentMemoryCorrectRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_memory_forget(
        &self,
        request: LocalAppAgentMemoryForgetRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_memory_switch(
        &self,
        request: LocalAppAgentMemorySwitchRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_memory_delete(
        &self,
        request: LocalAppAgentMemoryDeleteRequest,
    ) -> Pin<Box<dyn Future<Output = Result<JsonValue, LocalAppOperationError>> + Send + '_>>;

    fn agent_session_unary(
        &self,
        request: LocalAppAgentSessionRequest,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, LocalAppOperationError>> + Send + '_>>;

    fn agent_session_stream(
        &self,
        request: LocalAppAgentSessionRequest,
    ) -> Pin<
        Box<
            dyn Future<
                    Output = Result<LocalAppAgentSessionStreamReceiver, LocalAppOperationError>,
                > + Send
                + '_,
        >,
    >;

    /// Opens the single active reverse bidi `ServeLocalAppTunnel` stream on this
    /// session. Never holds `operation_gate` across the long-lived stream; any
    /// previous active tunnel on this session is aborted on replacement open.
    fn tunnel_open(
        &self,
        request: LocalAppTunnelOpenRequest,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<LocalAppTunnelOpenResult, LocalAppOperationError>>
                + Send
                + '_,
        >,
    >;

    /// Sends one protobuf-encoded `RemoteTunnelFrame` on the session's active
    /// `ServeLocalAppTunnel` stream without acquiring `operation_gate`.
    fn tunnel_send(
        &self,
        frame_bytes: Vec<u8>,
    ) -> Pin<Box<dyn Future<Output = Result<(), LocalAppOperationError>> + Send + '_>>;

    /// Synchronously aborts and closes the session's active tunnel, if any.
    fn tunnel_close(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<bool, LocalAppOperationError>> + Send + '_>>;
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalAppAgentSessionRequest {
    pub method_id: String,
    pub request_bytes: Vec<u8>,
    pub timeout: Option<std::time::Duration>,
}

pub type LocalAppAgentSessionStreamReceiver =
    tokio::sync::mpsc::Receiver<Result<Vec<u8>, LocalAppOperationError>>;

pub type LocalAppSessionFuture<'a> = Pin<
    Box<
        dyn Future<Output = Result<Box<dyn NimiLocalAppSession>, LocalAppOperationError>>
            + Send
            + 'a,
    >,
>;

pub trait NimiLocalAppCarrier: Send + Sync {
    fn open_local_app_session(&self) -> LocalAppSessionFuture<'_>;
}

pub type DesktopControlFuture<'a> = Pin<
    Box<
        dyn Future<Output = Result<Box<dyn NimiDesktopControl>, ProtectedCarrierError>> + Send + 'a,
    >,
>;

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-041
pub trait NimiProtectedLocalHostCarrier: FixedRuntimeServiceControl {
    /// Opens a mutually verified native connection and performs the empty
    /// OpenDesktopSession bootstrap internally. Session and boot-epoch bytes
    /// remain connection-bound and are never returned by this host API.
    fn open_desktop_control(&self) -> DesktopControlFuture<'_>;
}
