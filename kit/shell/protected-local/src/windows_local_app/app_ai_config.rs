use std::collections::{BTreeMap, BTreeSet};

use prost_types::{
    value::Kind as ProtoValueKind, ListValue, Struct as ProtoStruct, Value as ProtoValue,
};
use serde_json::{json, Map, Value as JsonValue};
use tonic::transport::Channel;

use crate::generated::{
    ai_config_capability_intent, ai_config_effective_selection, ai_config_owner,
    capability_profile, list_app_ai_config_options_request, list_app_ai_config_options_response,
    AiConfig, AiConfigCapabilityIntent, AiConfigCloudConnectorOptionsQuery,
    AiConfigCloudConnectorProjection, AiConfigCloudIntent, AiConfigCloudTargetOptionsQuery,
    AiConfigCloudTargetProjection, AiConfigEffectiveSelection, AiConfigEffectiveState,
    AiConfigExternalExecutorOptionsQuery, AiConfigExternalExecutorProjection,
    AiConfigExternalIntent, AiConfigExternalTargetOptionsQuery, AiConfigExternalTargetProjection,
    AiConfigLocalIntent, AiConfigLocalLoadoutOptionsQuery, AiConfigLocalResourceProjection,
    AppAiConfigPresetVoiceOption, AppAiConfigPresetVoiceOptionsQuery, AppAiConfigSelection,
    CapabilityFieldMode, CapabilityImplementationIdentity, CapabilityProfile, CloudModelTarget,
    CloudModelTargetSource, DeleteAppAiConfigSlotRequest, DeleteAppAiConfigSlotResponse,
    EmbedCapabilityProfile, ExternalExecutorAdapterKind, ExternalExecutorLocality,
    GetAppAiConfigRequest, GetAppAiConfigResponse, ImageCapabilityProfile, ImageControlType,
    ListAppAiConfigOptionsRequest, MediaCarrierMode, MediaInputRole, MediaKind,
    MediaRoleCapability, MusicCapabilityProfile, MusicScoreConditioning, MusicScoreFormat,
    MusicTranscriptionFormat, MusicTranscriptionPart, OverwriteAppAiConfigRequest,
    OverwriteAppAiConfigResponse, RealtimeCapabilityProfile, ReasonCode,
    ReasoningInputCapabilities, RoutePolicyConstraint, SeedAppAiConfigFromAccountDefaultRequest,
    SeedAppAiConfigFromAccountDefaultResponse, SeedSlotSpec, SpeechCapabilityProfile,
    StructuredOutputCapabilityProjection, TextCapabilityProfile, TextReplayCompatibility,
    ToolChoiceMode, ToolSpecKind, ToolUseCapabilityProjection, VerificationState,
    VideoCapabilityProfile, VoiceReferenceKind,
};
use crate::grpc_status::local_app_error_from_status;
use crate::{
    LocalAppAIConfigDeleteSlotRequest, LocalAppAIConfigLocalOptionsRequest,
    LocalAppAIConfigOverwriteRequest, LocalAppAIConfigSeedRequest, LocalAppOperationError,
    LocalAppReasonCode,
};

const MAX_JSON_DEPTH: usize = 32;
const MAX_JSON_NODES: usize = 100_000;

pub(super) fn is_valid_slot_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 {
        return false;
    }
    bytes[0].is_ascii_lowercase()
        && bytes[1..]
            .iter()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
}

pub(super) fn parse_route_policy(value: Option<&str>) -> Result<i32, LocalAppOperationError> {
    match value {
        None | Some("unspecified") => Ok(RoutePolicyConstraint::Unspecified as i32),
        Some("local-only") => Ok(RoutePolicyConstraint::LocalOnly as i32),
        Some(_) => Err(invalid_payload()),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppAiConfigSelectionInput {
    #[serde(default)]
    slot_id: String,
    #[serde(default)]
    expected_revision: String,
    #[serde(default)]
    expected_local_loadout_ref: String,
    #[serde(default)]
    expected_local_loadout_revision: String,
}

pub(super) fn parse_ai_config_selection(
    value: Option<JsonValue>,
) -> Result<Option<AppAiConfigSelection>, LocalAppOperationError> {
    value
        .map(|entry| {
            let input: AppAiConfigSelectionInput =
                serde_json::from_value(entry).map_err(|_| invalid_payload())?;
            if !input.slot_id.is_empty() && !is_valid_slot_id(&input.slot_id) {
                return Err(invalid_payload());
            }
            Ok(AppAiConfigSelection {
                slot_id: input.slot_id,
                expected_revision: input.expected_revision,
                expected_local_loadout_ref: input.expected_local_loadout_ref,
                expected_local_loadout_revision: input.expected_local_loadout_revision,
            })
        })
        .transpose()
}

fn validate_optional_slot_id(slot_id: Option<&str>) -> Result<(), LocalAppOperationError> {
    if let Some(slot_id) = slot_id {
        if !is_valid_slot_id(slot_id) {
            return Err(invalid_payload());
        }
    }
    Ok(())
}

fn is_valid_numeric_revision(value: &str) -> bool {
    value == "0"
        || (!value.is_empty()
            && value.as_bytes()[0] != b'0'
            && value.bytes().all(|byte| byte.is_ascii_digit())
            && value.parse::<u64>().is_ok())
}

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConfigQuery {
    slot_id: Option<String>,
    include_records: Option<bool>,
}

fn parse_config_query(query: Option<JsonValue>) -> Result<ConfigQuery, LocalAppOperationError> {
    let query: ConfigQuery = query
        .map(serde_json::from_value)
        .transpose()
        .map_err(|_| invalid_payload())?
        .unwrap_or_default();
    validate_optional_slot_id(query.slot_id.as_deref())?;
    Ok(query)
}

fn record_projection(
    record: crate::generated::AppAiConfigRecord,
) -> Result<JsonValue, LocalAppOperationError> {
    if !is_valid_slot_id(&record.slot_id) || record.revision.trim().is_empty() {
        return Err(untrusted());
    }
    Ok(json!({ "slotId": record.slot_id, "revision": record.revision }))
}

pub async fn get(
    channel: Channel,
    query: Option<JsonValue>,
) -> Result<JsonValue, LocalAppOperationError> {
    let query = parse_config_query(query)?;
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .get_app_ai_config(GetAppAiConfigRequest {
            owner: None,
            slot_id: query.slot_id,
            include_records: query.include_records,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_get_response(response)
}

fn project_get_response(
    response: GetAppAiConfigResponse,
) -> Result<JsonValue, LocalAppOperationError> {
    if response.revision.trim().is_empty() {
        return Err(untrusted());
    }
    let config = response.config.map(project_config).transpose()?;
    let effective = response
        .effective_selections
        .into_iter()
        .map(project_effective_selection)
        .collect::<Result<Vec<_>, _>>()?;
    let allowed_routes: &[&str] = match response
        .route_policy
        .and_then(|v| RoutePolicyConstraint::try_from(v).ok())
    {
        Some(RoutePolicyConstraint::Unspecified) => &["local", "cloud", "external"],
        Some(RoutePolicyConstraint::LocalOnly) => &["local"],
        None => &[],
    };
    let mut snapshot = json!({
        "config": config,
        "revision": response.revision,
        "allowedRoutes": allowed_routes,
        "effectiveSelections": effective,
    });
    if let Some(record) = response.record {
        snapshot["record"] = record_projection(record)?;
    }
    if let Some(directory) = response.directory {
        let records = directory
            .records
            .into_iter()
            .map(record_projection)
            .collect::<Result<Vec<_>, _>>()?;
        snapshot["records"] = json!(records);
    }
    Ok(snapshot)
}

pub async fn overwrite(
    channel: Channel,
    request: LocalAppAIConfigOverwriteRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    validate_optional_slot_id(request.slot_id.as_deref())?;
    let expected_revision = required_text_value(&request.expected_revision)?;
    let capabilities = parse_capabilities(request.capabilities)?;
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .overwrite_app_ai_config(OverwriteAppAiConfigRequest {
            config: Some(AiConfig {
                owner: None,
                capabilities,
            }),
            expected_revision,
            slot_id: request.slot_id,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let record = response.record.clone().map(record_projection).transpose()?;
    let mut result = project_overwrite_response(response)?;
    if let Some(record) = record {
        result["record"] = record;
    }
    Ok(result)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SeedSlotInput {
    slot_id: String,
    capability_contracts: Vec<String>,
    #[serde(default)]
    route_policy: Option<String>,
}

fn parse_seed_slots(value: JsonValue) -> Result<Vec<SeedSlotSpec>, LocalAppOperationError> {
    let entries: Vec<SeedSlotInput> =
        serde_json::from_value(value).map_err(|_| invalid_payload())?;
    if entries.is_empty() || entries.len() > 64 {
        return Err(invalid_payload());
    }
    let mut slots = Vec::with_capacity(entries.len());
    for entry in entries {
        if !is_valid_slot_id(&entry.slot_id) || entry.capability_contracts.is_empty() {
            return Err(invalid_payload());
        }
        let capability_contracts = entry
            .capability_contracts
            .iter()
            .map(|contract| required_text_value(contract))
            .collect::<Result<Vec<_>, _>>()?;
        let route_policy = parse_route_policy(entry.route_policy.as_deref())?;
        slots.push(SeedSlotSpec {
            slot_id: entry.slot_id,
            capability_contracts,
            route_policy,
        });
    }
    Ok(slots)
}

fn project_seed_response(
    response: SeedAppAiConfigFromAccountDefaultResponse,
) -> Result<JsonValue, LocalAppOperationError> {
    if response
        .seeded_slots
        .iter()
        .any(|slot_id| !is_valid_slot_id(slot_id))
        || response
            .missing_slots
            .iter()
            .any(|slot_id| !is_valid_slot_id(slot_id))
    {
        return Err(untrusted());
    }
    Ok(json!({
        "seededSlots": response.seeded_slots,
        "missingSlots": response.missing_slots,
    }))
}

pub async fn seed_from_account_default(
    channel: Channel,
    request: LocalAppAIConfigSeedRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    let slots = parse_seed_slots(request.slots)?;
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .seed_app_ai_config_from_account_default(SeedAppAiConfigFromAccountDefaultRequest {
            slots,
            owner: None,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_seed_response(response)
}

fn validate_delete_slot_request(
    request: &LocalAppAIConfigDeleteSlotRequest,
) -> Result<(), LocalAppOperationError> {
    if !is_valid_slot_id(&request.slot_id) || !is_valid_numeric_revision(&request.expected_revision)
    {
        return Err(invalid_payload());
    }
    Ok(())
}

fn project_delete_slot_response(
    response: DeleteAppAiConfigSlotResponse,
) -> Result<JsonValue, LocalAppOperationError> {
    if response.revision.trim().is_empty() {
        return Err(untrusted());
    }
    let reason = ReasonCode::try_from(response.reason_code).map_err(|_| untrusted())?;
    if response.deleted {
        if reason != ReasonCode::Unspecified {
            return Err(untrusted());
        }
        return Ok(json!({
            "outcome": "deleted",
            "revision": response.revision,
        }));
    }
    if reason != ReasonCode::AiConfigRevisionConflict {
        return Err(untrusted());
    }
    Ok(json!({
        "outcome": "conflict",
        "revision": response.revision,
        "reasonCode": reason.as_str_name(),
    }))
}

pub async fn delete_slot(
    channel: Channel,
    request: LocalAppAIConfigDeleteSlotRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    validate_delete_slot_request(&request)?;
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .delete_app_ai_config_slot(DeleteAppAiConfigSlotRequest {
            owner: None,
            slot_id: request.slot_id,
            expected_revision: request.expected_revision,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    project_delete_slot_response(response)
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r014
fn project_overwrite_response(
    response: OverwriteAppAiConfigResponse,
) -> Result<JsonValue, LocalAppOperationError> {
    if response.revision.trim().is_empty() {
        return Err(untrusted());
    }
    let config = response.config.map(project_config).transpose()?;
    let reason = ReasonCode::try_from(response.reason_code).map_err(|_| untrusted())?;
    if response.committed {
        if reason != ReasonCode::Unspecified || config.is_none() {
            return Err(untrusted());
        }
        return Ok(json!({
            "outcome": "committed",
            "config": config,
            "revision": response.revision,
        }));
    }
    if reason != ReasonCode::AiConfigRevisionConflict {
        return Err(untrusted());
    }
    Ok(json!({
        "outcome": "conflict",
        "config": config,
        "revision": response.revision,
        "reasonCode": reason.as_str_name(),
    }))
}

fn build_local_options_query(
    request: &LocalAppAIConfigLocalOptionsRequest,
) -> Result<list_app_ai_config_options_request::Query, LocalAppOperationError> {
    if (request.kind != "preset-voices" && request.slot_id.is_some())
        || (request.kind != "cloud-targets" && request.refresh_live)
    {
        return Err(invalid_payload());
    }
    match request.kind.as_str() {
        "local-loadouts" => Ok(list_app_ai_config_options_request::Query::LocalLoadouts(
            AiConfigLocalLoadoutOptionsQuery {
                capability_contract: required_text_value(&request.capability_contract)?,
                search: request.search.clone(),
            },
        )),
        "cloud-connectors" => Ok(list_app_ai_config_options_request::Query::CloudConnectors(
            AiConfigCloudConnectorOptionsQuery {
                capability_contract: required_text_value(&request.capability_contract)?,
                search: request.search.clone(),
            },
        )),
        "cloud-targets" => Ok(list_app_ai_config_options_request::Query::CloudTargets(
            AiConfigCloudTargetOptionsQuery {
                capability_contract: required_text_value(&request.capability_contract)?,
                connector_ref: required_text_value(&request.connector_ref)?,
                refresh_live: request.refresh_live,
                search: request.search.clone(),
            },
        )),
        "external-executors"
            if request.connector_ref.is_empty() && request.executor_ref.is_empty() =>
        {
            Ok(list_app_ai_config_options_request::Query::ExternalExecutors(
                AiConfigExternalExecutorOptionsQuery {
                    capability_contract: required_text_value(&request.capability_contract)?,
                    search: request.search.clone(),
                },
            ))
        }
        "external-targets" if request.connector_ref.is_empty() => {
            Ok(list_app_ai_config_options_request::Query::ExternalTargets(
                AiConfigExternalTargetOptionsQuery {
                    capability_contract: required_text_value(&request.capability_contract)?,
                    executor_ref: required_text_value(&request.executor_ref)?,
                    search: request.search.clone(),
                },
            ))
        }
        "preset-voices"
            if request.capability_contract.is_empty()
                && request.connector_ref.is_empty()
                && request.executor_ref.is_empty()
                && request.search.is_empty() =>
        {
            validate_optional_slot_id(request.slot_id.as_deref())?;
            Ok(list_app_ai_config_options_request::Query::PresetVoices(
                AppAiConfigPresetVoiceOptionsQuery {
                    slot_id: request.slot_id.clone(),
                },
            ))
        }
        _ => Err(invalid_payload()),
    }
}

pub async fn list_local_options(
    channel: Channel,
    request: LocalAppAIConfigLocalOptionsRequest,
) -> Result<JsonValue, LocalAppOperationError> {
    let query = build_local_options_query(&request)?;
    let response = crate::grpc_limits::runtime_ai_client(channel)
        .list_app_ai_config_options(ListAppAiConfigOptionsRequest {
            query: Some(query),
            owner: None,
        })
        .await
        .map_err(local_app_error_from_status)?
        .into_inner();
    let (kind, options) = match response.result.ok_or_else(untrusted)? {
        list_app_ai_config_options_response::Result::LocalLoadouts(value)
            if request.kind == "local-loadouts" =>
        {
            (
                "local-loadouts",
                value
                    .options
                    .into_iter()
                    .map(project_local_resource)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::CloudConnectors(value)
            if request.kind == "cloud-connectors" =>
        {
            (
                "cloud-connectors",
                value
                    .options
                    .into_iter()
                    .map(project_cloud_connector)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::CloudTargets(value)
            if request.kind == "cloud-targets" =>
        {
            (
                "cloud-targets",
                value
                    .options
                    .into_iter()
                    .map(project_cloud_target)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::ExternalExecutors(value)
            if request.kind == "external-executors" =>
        {
            (
                "external-executors",
                value
                    .options
                    .into_iter()
                    .map(project_external_executor)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::ExternalTargets(value)
            if request.kind == "external-targets" =>
        {
            (
                "external-targets",
                value
                    .options
                    .into_iter()
                    .map(project_external_target)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        list_app_ai_config_options_response::Result::PresetVoices(value)
            if request.kind == "preset-voices" =>
        {
            (
                "preset-voices",
                value
                    .options
                    .into_iter()
                    .map(project_preset_voice)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        _ => return Err(untrusted()),
    };
    Ok(json!({ "kind": kind, "options": options, "truncated": response.truncated }))
}

fn project_preset_voice(
    voice: AppAiConfigPresetVoiceOption,
) -> Result<JsonValue, LocalAppOperationError> {
    let supported_langs = voice
        .supported_langs
        .into_iter()
        .map(|lang| required_text_value(&lang))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "voiceId": required_text_value(&voice.voice_id)?,
        "name": required_text_value(&voice.name)?,
        "supportedLangs": supported_langs,
    }))
}

pub(super) fn project_effective_selection(
    selection: AiConfigEffectiveSelection,
) -> Result<JsonValue, LocalAppOperationError> {
    let capability_contract = required_text_value(&selection.capability_contract)?;
    let state = project_effective_state(selection.state)?;
    let resource = match selection.resource {
        Some(ai_config_effective_selection::Resource::Local(local)) => json!({
            "oneofKind": "local",
            "local": project_local_resource(local)?,
        }),
        Some(ai_config_effective_selection::Resource::Cloud(_))
            if selection.verification_state != VerificationState::Unspecified as i32 =>
        {
            return Err(untrusted());
        }
        Some(ai_config_effective_selection::Resource::Cloud(cloud)) => json!({
            "oneofKind": "cloud",
            "cloud": {
                "connector": project_cloud_connector(cloud.connector.ok_or_else(untrusted)?)?,
                "target": project_cloud_target(cloud.target.ok_or_else(untrusted)?)?,
            },
        }),
        Some(ai_config_effective_selection::Resource::External(external)) => json!({
            "oneofKind": "external",
            "external": {
                "executor": project_external_executor(external.executor.ok_or_else(untrusted)?)?,
                "target": project_external_target(external.target.ok_or_else(untrusted)?)?,
            },
        }),
        None => JsonValue::Null,
    };
    let mut projected = json!({
        "capabilityContract": capability_contract,
        "state": state,
        "resource": resource,
        "reasons": selection.reasons,
    });
    if let Some(rev) = selection.local_loadout_revision {
        projected["localLoadoutRevision"] = json!(rev);
    }
    if let Some(verification_state) = project_verification_state(selection.verification_state)? {
        projected["verificationState"] = json!(verification_state);
    }
    if let Some(profile) = selection.capability_profile {
        projected["capabilityProfile"] = project_capability_profile(profile)?;
    }
    Ok(projected)
}

pub(super) fn project_cloud_connector(
    resource: AiConfigCloudConnectorProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if resource
        .selectable_dialects
        .iter()
        .any(|dialect| dialect.is_empty() || dialect.trim() != dialect)
    {
        return Err(untrusted());
    }
    Ok(json!({
        "connectorRef": required_text_value(&resource.connector_ref)?,
        "label": required_text_value(&resource.label)?,
        "provider": required_text_value(&resource.provider)?,
        "state": project_effective_state(resource.state)?,
        "reasons": resource.reasons,
        "selectableDialects": resource.selectable_dialects,
        "supportsLiveDiscovery": resource.supports_live_discovery,
    }))
}

pub(super) fn project_cloud_target(
    resource: AiConfigCloudTargetProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let mut projected = json!({
        "connectorRef": required_text_value(&resource.connector_ref)?,
        "label": required_text_value(&resource.label)?,
        "capabilityContract": required_text_value(&resource.capability_contract)?,
        "target": project_cloud_model_target(resource.target.ok_or_else(untrusted)?)?,
        "supportedFeatures": resource.supported_features,
        "state": project_effective_state(resource.state)?,
        "reasons": resource.reasons,
    });
    if let Some(profile) = resource.capability_profile {
        projected["capabilityProfile"] = project_capability_profile(profile)?;
    }
    Ok(projected)
}

pub(super) fn project_local_resource(
    resource: AiConfigLocalResourceProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let implementation = resource
        .implementation
        .map(project_implementation)
        .transpose()?
        .unwrap_or(JsonValue::Null);
    let mut projected = json!({
        "loadoutRef": required_text_value(&resource.loadout_ref)?,
        "label": required_text_value(&resource.label)?,
        "capabilityContract": required_text_value(&resource.capability_contract)?,
        "implementation": implementation,
        "implementationSupportedFeatures": resource.implementation_supported_features,
        "configuredFeatures": resource.configured_features,
        "state": project_effective_state(resource.state)?,
        "reasons": resource.reasons,
    });
    if let Some(verification_state) = project_verification_state(resource.verification_state)? {
        projected["verificationState"] = json!(verification_state);
    }
    if let Some(profile) = resource.capability_profile {
        projected["capabilityProfile"] = project_capability_profile(profile)?;
    }
    Ok(projected)
}

pub(super) fn project_external_executor(
    resource: AiConfigExternalExecutorProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if resource
        .reasons
        .iter()
        .any(|reason| reason.is_empty() || reason.trim() != reason)
    {
        return Err(untrusted());
    }
    let state = project_effective_state(resource.state)?;
    if !matches!(state, "ready" | "blocked") {
        return Err(untrusted());
    }
    Ok(json!({
        "executorRef": required_text_value(&resource.executor_ref).map_err(|_| untrusted())?,
        "displayName": required_text_value(&resource.display_name).map_err(|_| untrusted())?,
        "adapterKind": project_external_adapter_kind(resource.adapter_kind)?,
        "locality": project_external_locality(resource.locality)?,
        "state": state,
        "reasons": resource.reasons,
    }))
}

pub(super) fn project_external_target(
    resource: AiConfigExternalTargetProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    if resource
        .supported_features
        .iter()
        .any(|feature| feature.is_empty() || feature.trim() != feature)
        || resource
            .reasons
            .iter()
            .any(|reason| reason.is_empty() || reason.trim() != reason)
    {
        return Err(untrusted());
    }
    let state = project_effective_state(resource.state)?;
    if !matches!(state, "ready" | "blocked") {
        return Err(untrusted());
    }
    let capability_contract =
        required_text_value(&resource.capability_contract).map_err(|_| untrusted())?;
    let mut projected = json!({
        "executorRef": required_text_value(&resource.executor_ref).map_err(|_| untrusted())?,
        "targetRef": required_text_value(&resource.target_ref).map_err(|_| untrusted())?,
        "displayName": required_text_value(&resource.display_name).map_err(|_| untrusted())?,
        "capabilityContract": capability_contract,
        "adapterKind": project_external_adapter_kind(resource.adapter_kind)?,
        "locality": project_external_locality(resource.locality)?,
        "supportedFeatures": resource.supported_features,
        "state": state,
        "reasons": resource.reasons,
    });
    if !resource.content_sha256.is_empty() {
        projected["contentSha256"] = JsonValue::String(
            required_text_value(&resource.content_sha256).map_err(|_| untrusted())?,
        );
    }
    if !resource.model_name.is_empty() {
        projected["modelName"] =
            JsonValue::String(required_text_value(&resource.model_name).map_err(|_| untrusted())?);
    }
    if let Some(context_length) = resource.context_length {
        if context_length == 0 || context_length > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["contextLength"] = json!(context_length);
    }
    if let Some(embedding_dimensions) = resource.embedding_dimensions {
        if embedding_dimensions == 0 {
            return Err(untrusted());
        }
        projected["embeddingDimensions"] = json!(embedding_dimensions);
    }
    if let Some(verification_state) = project_verification_state(resource.verification_state)? {
        projected["verificationState"] = json!(verification_state);
    }
    if let Some(profile) = resource.capability_profile {
        projected["capabilityProfile"] = project_capability_profile(profile)?;
    }
    Ok(projected)
}

fn project_external_adapter_kind(value: i32) -> Result<&'static str, LocalAppOperationError> {
    match ExternalExecutorAdapterKind::try_from(value).map_err(|_| untrusted())? {
        ExternalExecutorAdapterKind::ComfyuiServer => Ok("comfyui_server"),
        ExternalExecutorAdapterKind::ComfyApiV2 => Ok("comfy_api_v2"),
        ExternalExecutorAdapterKind::Ollama => Ok("ollama"),
        ExternalExecutorAdapterKind::Unspecified => Err(untrusted()),
    }
}

fn project_external_locality(value: i32) -> Result<&'static str, LocalAppOperationError> {
    match ExternalExecutorLocality::try_from(value).map_err(|_| untrusted())? {
        ExternalExecutorLocality::SameHost => Ok("same_host"),
        ExternalExecutorLocality::Lan => Ok("lan"),
        ExternalExecutorLocality::Cloud => Ok("cloud"),
        ExternalExecutorLocality::Unspecified => Err(untrusted()),
    }
}

fn project_verification_state(value: i32) -> Result<Option<&'static str>, LocalAppOperationError> {
    match VerificationState::try_from(value).map_err(|_| untrusted())? {
        VerificationState::Verified => Ok(Some("verified")),
        VerificationState::Unverified => Ok(Some("unverified")),
        VerificationState::Unspecified => Ok(None),
    }
}

fn parse_cloud_model_target(value: &JsonValue) -> Result<CloudModelTarget, LocalAppOperationError> {
    let object = exact_object(
        value,
        &[
            "provider",
            "modelId",
            "wireDialect",
            "targetSource",
            "providerBindingId",
        ],
        &["provider", "modelId", "targetSource"],
    )?;
    let provider = required_bounded_text(object.get("provider"), 128)?;
    let model_id = required_bounded_text(object.get("modelId"), 256)?;
    let wire_dialect = optional_bounded_text(object.get("wireDialect"), 128)?;
    let target_source = match object
        .get("targetSource")
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?
    {
        "catalog" => CloudModelTargetSource::Catalog,
        "discovered" => CloudModelTargetSource::Discovered,
        "direct" => CloudModelTargetSource::Direct,
        _ => return Err(invalid_payload()),
    };
    let provider_binding_id = optional_bounded_text(object.get("providerBindingId"), 256)?;
    Ok(CloudModelTarget {
        provider,
        model_id,
        wire_dialect,
        target_source: target_source as i32,
        provider_binding_id,
    })
}

fn project_cloud_model_target(
    target: CloudModelTarget,
) -> Result<JsonValue, LocalAppOperationError> {
    let provider = runtime_required_text(&target.provider, 128)?;
    let model_id = runtime_required_text(&target.model_id, 256)?;
    let wire_dialect = runtime_optional_text(&target.wire_dialect, 128)?;
    let target_source =
        match CloudModelTargetSource::try_from(target.target_source).map_err(|_| untrusted())? {
            CloudModelTargetSource::Catalog => "catalog",
            CloudModelTargetSource::Discovered => "discovered",
            CloudModelTargetSource::Direct => "direct",
            CloudModelTargetSource::Unspecified => return Err(untrusted()),
        };
    let provider_binding_id = runtime_optional_text(&target.provider_binding_id, 256)?;
    let mut projected = json!({
        "provider": provider,
        "modelId": model_id,
        "wireDialect": wire_dialect,
        "targetSource": target_source,
    });
    if !provider_binding_id.is_empty() {
        projected["providerBindingId"] = JsonValue::String(provider_binding_id);
    }
    Ok(projected)
}

fn project_capability_profile(
    profile: CapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    let wire_dialect = runtime_optional_text(&profile.wire_dialect, 128)?;
    if profile.input_roles.len() > 64 || profile.silent_ignore_fields.len() > 64 {
        return Err(untrusted());
    }
    let input_roles = profile
        .input_roles
        .into_iter()
        .map(project_media_role_capability)
        .collect::<Result<Vec<_>, _>>()?;
    let silent_ignore_fields = profile
        .silent_ignore_fields
        .into_iter()
        .map(|field| runtime_required_text(&field, 128))
        .collect::<Result<Vec<_>, _>>()?;
    let mut projected = json!({
        "wireDialect": wire_dialect,
        "inputRoles": input_roles,
        "silentIgnoreFields": silent_ignore_fields,
    });
    if let Some(tokens) = profile.context_window_tokens {
        if tokens == 0 || tokens > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["contextWindowTokens"] = json!(tokens);
    }
    if let Some(detail) = profile.detail {
        projected["detail"] = match detail {
            capability_profile::Detail::Text(text) => json!({
                "oneofKind": "text",
                "text": project_text_capability_profile(text)?,
            }),
            capability_profile::Detail::Image(image) => json!({
                "oneofKind": "image",
                "image": project_image_capability_profile(image)?,
            }),
            capability_profile::Detail::Video(video) => json!({
                "oneofKind": "video",
                "video": project_video_capability_profile(video)?,
            }),
            capability_profile::Detail::Embed(embed) => json!({
                "oneofKind": "embed",
                "embed": project_embed_capability_profile(embed)?,
            }),
            capability_profile::Detail::Speech(speech) => json!({
                "oneofKind": "speech",
                "speech": project_speech_capability_profile(speech)?,
            }),
            capability_profile::Detail::Realtime(realtime) => json!({
                "oneofKind": "realtime",
                "realtime": project_realtime_capability_profile(realtime)?,
            }),
            capability_profile::Detail::Music(music) => json!({
                "oneofKind": "music",
                "music": project_music_capability_profile(music)?,
            }),
        };
    }
    Ok(projected)
}

fn project_media_role_capability(
    value: MediaRoleCapability,
) -> Result<JsonValue, LocalAppOperationError> {
    let role = match MediaInputRole::try_from(value.role).map_err(|_| untrusted())? {
        MediaInputRole::Source => "source",
        MediaInputRole::Reference => "reference",
        MediaInputRole::Mask => "mask",
        MediaInputRole::Markup => "markup",
        MediaInputRole::Control => "control",
        MediaInputRole::Identity => "identity",
        MediaInputRole::Performance => "performance",
        MediaInputRole::FirstFrame => "first_frame",
        MediaInputRole::LastFrame => "last_frame",
        MediaInputRole::Score => "score",
        MediaInputRole::Unspecified => return Err(untrusted()),
    };
    let media_kind = match MediaKind::try_from(value.media_kind).map_err(|_| untrusted())? {
        MediaKind::Image => "image",
        MediaKind::Video => "video",
        MediaKind::Audio => "audio",
        MediaKind::Document => "document",
        MediaKind::Score => "score",
        MediaKind::Unspecified => return Err(untrusted()),
    };
    let carrier_mode = match MediaCarrierMode::try_from(value.carrier_mode).map_err(|_| untrusted())?
    {
        MediaCarrierMode::ArtifactOnly => "artifact_only",
        MediaCarrierMode::HttpsUrlOnly => "https_url_only",
        MediaCarrierMode::ArtifactOrHttpsUrl => "artifact_or_https_url",
        MediaCarrierMode::Unspecified => return Err(untrusted()),
    };
    if value.accepted_mime_types.len() > 32 {
        return Err(untrusted());
    }
    let accepted_mime_types = value
        .accepted_mime_types
        .into_iter()
        .map(|mime| runtime_required_text(&mime, 128))
        .collect::<Result<Vec<_>, _>>()?;
    let mut projected = json!({
        "role": role,
        "mediaKind": media_kind,
        "minItems": value.min_items,
        "acceptedMimeTypes": accepted_mime_types,
        "carrierMode": carrier_mode,
    });
    if let Some(max_items) = value.max_items {
        if max_items < value.min_items {
            return Err(untrusted());
        }
        projected["maxItems"] = json!(max_items);
    }
    if let Some(max_item_bytes) = value.max_item_bytes {
        if max_item_bytes == 0 || max_item_bytes > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["maxItemBytes"] = json!(max_item_bytes);
    }
    Ok(projected)
}

fn project_text_capability_profile(
    value: TextCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.accepted_attachment_mimes.len() > 32 {
        return Err(untrusted());
    }
    let accepted_attachment_mimes = value
        .accepted_attachment_mimes
        .into_iter()
        .map(|mime| runtime_required_text(&mime, 128))
        .collect::<Result<Vec<_>, _>>()?;
    let mut projected = json!({
        "supportsStreaming": value.supports_streaming,
        "acceptedAttachmentMimes": accepted_attachment_mimes,
    });
    if let Some(tool_use) = value.tool_use {
        projected["toolUse"] = project_tool_use(tool_use)?;
    }
    if let Some(reasoning) = value.reasoning {
        projected["reasoning"] = project_reasoning_input(reasoning)?;
    }
    if let Some(structured_output) = value.structured_output {
        projected["structuredOutput"] = project_structured_output(structured_output);
    }
    if let Some(replay) = value.replay {
        projected["replay"] = project_text_replay(replay)?;
    }
    Ok(projected)
}

fn project_structured_output(value: StructuredOutputCapabilityProjection) -> JsonValue {
    json!({
        "jsonObjectSync": value.json_object_sync,
        "jsonObjectStream": value.json_object_stream,
        "strictJsonSchemaSync": value.strict_json_schema_sync,
        "strictJsonSchemaStream": value.strict_json_schema_stream,
    })
}

fn project_reasoning_input(
    input: ReasoningInputCapabilities,
) -> Result<JsonValue, LocalAppOperationError> {
    if input.efforts.iter().any(|v| {
        !matches!(
            v.as_str(),
            "model-default" | "minimal" | "low" | "medium" | "high" | "xhigh" | "maximum"
        )
    }) || input
        .presentations
        .iter()
        .any(|v| !matches!(v.as_str(), "hidden" | "summary"))
        || input.efforts.iter().collect::<BTreeSet<_>>().len() != input.efforts.len()
        || input.presentations.iter().collect::<BTreeSet<_>>().len() != input.presentations.len()
    {
        return Err(untrusted());
    }
    Ok(json!({
        "followsModelDefault": input.follows_model_default,
        "supportsDisabled": input.supports_disabled,
        "supportsRequired": input.supports_required,
        "supportsAdaptive": input.supports_adaptive,
        "supportsBudget": input.supports_budget,
        "efforts": input.efforts,
        "presentations": input.presentations,
    }))
}

fn project_text_replay(
    replay: TextReplayCompatibility,
) -> Result<JsonValue, LocalAppOperationError> {
    if replay.accepted_carriers.len() > 16 {
        return Err(untrusted());
    }
    let mut identities = BTreeSet::new();
    let mut formats = Vec::new();
    for format in replay.accepted_carriers {
        let kind = runtime_required_text(&format.kind, 128)?;
        if format.version == 0
            || !identities.insert((kind.to_owned(), format.version))
            || format.execution_modes.is_empty()
            || format.execution_modes.len() > 2
        {
            return Err(untrusted());
        }
        let mut modes = Vec::new();
        for mode in format.execution_modes {
            let name = match mode {
                1 => "sync",
                2 => "stream",
                _ => return Err(untrusted()),
            };
            if modes.contains(&name) {
                return Err(untrusted());
            }
            modes.push(name);
        }
        formats.push(json!({
            "kind": kind,
            "version": format.version,
            "executionModes": modes,
        }));
    }
    Ok(json!({ "acceptedCarriers": formats }))
}

fn project_image_capability_profile(
    value: ImageCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.supported_control_types.len() > 16
        || value.supported_backgrounds.len() > 3
        || value.supported_backgrounds.iter().any(|background| {
            !matches!(background.as_str(), "auto" | "transparent" | "opaque")
        })
        || value.supported_output_formats.len() > 16
        || value.supported_sizes.len() > 64
        || value.supported_aspect_ratios.len() > 64
        || value.supported_scales.len() > 32
    {
        return Err(untrusted());
    }
    let supported_control_types = value
        .supported_control_types
        .into_iter()
        .map(
            |kind| match ImageControlType::try_from(kind).map_err(|_| untrusted())? {
                ImageControlType::Openpose => Ok("openpose"),
                ImageControlType::Depth => Ok("depth"),
                ImageControlType::Scribble => Ok("scribble"),
                ImageControlType::Canny => Ok("canny"),
                ImageControlType::Normal => Ok("normal"),
                ImageControlType::Segment => Ok("segment"),
                ImageControlType::Tile => Ok("tile"),
                ImageControlType::Repaint => Ok("repaint"),
                ImageControlType::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let supported_output_formats = value
        .supported_output_formats
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 32))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_sizes = value
        .supported_sizes
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_aspect_ratios = value
        .supported_aspect_ratios
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    if value.supported_scales.iter().any(|&scale| scale == 0) {
        return Err(untrusted());
    }
    let mut projected = json!({
        "supportedControlTypes": supported_control_types,
        "supportedOutputFormats": supported_output_formats,
        "supportedBackgrounds": value.supported_backgrounds,
        "supportedSizes": supported_sizes,
        "supportedAspectRatios": supported_aspect_ratios,
        "supportsNegativePrompt": value.supports_negative_prompt,
        "supportsSeed": value.supports_seed,
        "supportsStrength": value.supports_strength,
        "supportedScales": value.supported_scales,
    });
    if let Some(max_n) = value.max_n {
        if max_n == 0 {
            return Err(untrusted());
        }
        projected["maxN"] = json!(max_n);
    }
    if let Some(max_total_input_bytes) = value.max_total_input_bytes {
        if max_total_input_bytes == 0 || max_total_input_bytes > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["maxTotalInputBytes"] = json!(max_total_input_bytes);
    }
    Ok(projected)
}

fn project_video_capability_profile(
    value: VideoCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.supported_modes.len() > 32
        || value.supported_resolutions.len() > 64
        || value.supported_aspect_ratios.len() > 64
        || value.supported_duration_seconds.len() > 64
        || value.supported_scales.len() > 32
    {
        return Err(untrusted());
    }
    let supported_modes = value
        .supported_modes
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_resolutions = value
        .supported_resolutions
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_aspect_ratios = value
        .supported_aspect_ratios
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    if value.supported_duration_seconds.iter().any(|&sec| sec == 0)
        || value.supported_scales.iter().any(|&scale| scale == 0)
    {
        return Err(untrusted());
    }
    let mut projected = json!({
        "supportedModes": supported_modes,
        "supportedResolutions": supported_resolutions,
        "supportedAspectRatios": supported_aspect_ratios,
        "supportedDurationSeconds": value.supported_duration_seconds,
        "supportsGenerateAudio": value.supports_generate_audio,
        "supportsReturnLastFrame": value.supports_return_last_frame,
        "supportsNegativePrompt": value.supports_negative_prompt,
        "supportsSeed": value.supports_seed,
        "supportedScales": value.supported_scales,
    });
    if let Some(max_total_input_bytes) = value.max_total_input_bytes {
        if max_total_input_bytes == 0 || max_total_input_bytes > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["maxTotalInputBytes"] = json!(max_total_input_bytes);
    }
    Ok(projected)
}

fn project_embed_capability_profile(
    value: EmbedCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.supported_purposes.len() > 64 {
        return Err(untrusted());
    }
    let supported_purposes = value
        .supported_purposes
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let mut projected = json!({
        "supportsCustomDimensions": value.supports_custom_dimensions,
        "supportedPurposes": supported_purposes,
    });
    if let Some(output_dimension) = value.output_dimension {
        if output_dimension == 0 {
            return Err(untrusted());
        }
        projected["outputDimension"] = json!(output_dimension);
    }
    if let Some(max_batch_size) = value.max_batch_size {
        if max_batch_size == 0 {
            return Err(untrusted());
        }
        projected["maxBatchSize"] = json!(max_batch_size);
    }
    Ok(projected)
}

fn project_capability_field_mode(
    value: i32,
) -> Result<Option<&'static str>, LocalAppOperationError> {
    match CapabilityFieldMode::try_from(value).map_err(|_| untrusted())? {
        CapabilityFieldMode::Unspecified => Ok(None),
        CapabilityFieldMode::Unsupported => Ok(Some("unsupported")),
        CapabilityFieldMode::Optional => Ok(Some("optional")),
        CapabilityFieldMode::Required => Ok(Some("required")),
    }
}

fn project_speech_capability_profile(
    value: SpeechCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.supported_audio_formats.len() > 32
        || value.supported_languages.len() > 256
        || value.supported_voice_ref_kinds.len() > 32
    {
        return Err(untrusted());
    }
    let supported_audio_formats = value
        .supported_audio_formats
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 32))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_languages = value
        .supported_languages
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_voice_ref_kinds = value
        .supported_voice_ref_kinds
        .into_iter()
        .map(
            |kind| match VoiceReferenceKind::try_from(kind).map_err(|_| untrusted())? {
                VoiceReferenceKind::Preset => Ok("preset"),
                VoiceReferenceKind::VoiceAsset => Ok("voice_asset"),
                VoiceReferenceKind::ProviderVoiceRef => Ok("provider_voice_ref"),
                VoiceReferenceKind::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let mut projected = json!({
        "supportedAudioFormats": supported_audio_formats,
        "supportedLanguages": supported_languages,
        "supportsNativeStreaming": value.supports_native_streaming,
        "supportsLanguageSelection": value.supports_language_selection,
        "supportsTimestamps": value.supports_timestamps,
        "supportsDiarization": value.supports_diarization,
        "supportsVoiceCloning": value.supports_voice_cloning,
        "supportedVoiceRefKinds": supported_voice_ref_kinds,
        "supportsSemitoneShift": value.supports_semitone_shift,
        "supportsRange": value.supports_range,
    });
    if let Some(max_reference_bytes) = value.max_reference_bytes {
        if max_reference_bytes == 0 || max_reference_bytes > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["maxReferenceBytes"] = json!(max_reference_bytes);
    }
    if let Some(max_reference_duration_seconds) = value.max_reference_duration_seconds {
        if max_reference_duration_seconds == 0 {
            return Err(untrusted());
        }
        projected["maxReferenceDurationSeconds"] = json!(max_reference_duration_seconds);
    }
    if let Some(mode) = project_capability_field_mode(value.reference_text_mode)? {
        projected["referenceTextMode"] = json!(mode);
    }
    if let (Some(min_shift), Some(max_shift)) = (value.min_semitone_shift, value.max_semitone_shift)
    {
        if min_shift > max_shift {
            return Err(untrusted());
        }
    }
    if let Some(min_semitone_shift) = value.min_semitone_shift {
        projected["minSemitoneShift"] = json!(min_semitone_shift);
    }
    if let Some(max_semitone_shift) = value.max_semitone_shift {
        projected["maxSemitoneShift"] = json!(max_semitone_shift);
    }
    if let Some(max_source_duration_seconds) = value.max_source_duration_seconds {
        if max_source_duration_seconds == 0 {
            return Err(untrusted());
        }
        projected["maxSourceDurationSeconds"] = json!(max_source_duration_seconds);
    }
    Ok(projected)
}

fn project_music_capability_profile(
    value: MusicCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.score_formats.len() > 16
        || value.score_conditioning.len() > 16
        || value.transcription_parts.len() > 16
        || value.transcription_output_formats.len() > 16
        || value.supported_output_formats.len() > 32
    {
        return Err(untrusted());
    }
    let lyrics_mode = project_capability_field_mode(value.lyrics_mode)?.unwrap_or("");
    let score_mode = project_capability_field_mode(value.score_mode)?.unwrap_or("");
    let score_formats = value
        .score_formats
        .into_iter()
        .map(
            |format| match MusicScoreFormat::try_from(format).map_err(|_| untrusted())? {
                MusicScoreFormat::Abc => Ok("abc"),
                MusicScoreFormat::Midi => Ok("midi"),
                MusicScoreFormat::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let score_conditioning = value
        .score_conditioning
        .into_iter()
        .map(|conditioning| {
            match MusicScoreConditioning::try_from(conditioning).map_err(|_| untrusted())? {
                MusicScoreConditioning::MelodyOnly => Ok("melody-only"),
                MusicScoreConditioning::MelodyAndHarmony => Ok("melody-and-harmony"),
                MusicScoreConditioning::Unspecified => Err(untrusted()),
            }
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let transcription_parts = value
        .transcription_parts
        .into_iter()
        .map(|part| {
            match MusicTranscriptionPart::try_from(part).map_err(|_| untrusted())? {
                MusicTranscriptionPart::VocalMelody => Ok("vocal-melody"),
                MusicTranscriptionPart::LeadSheet => Ok("lead-sheet"),
                MusicTranscriptionPart::FullArrangement => Ok("full-arrangement"),
                MusicTranscriptionPart::NoteEvents => Ok("note-events"),
                MusicTranscriptionPart::Unspecified => Err(untrusted()),
            }
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let transcription_output_formats = value
        .transcription_output_formats
        .into_iter()
        .map(|format| {
            match MusicTranscriptionFormat::try_from(format).map_err(|_| untrusted())? {
                MusicTranscriptionFormat::Abc => Ok("abc"),
                MusicTranscriptionFormat::Midi => Ok("midi"),
                MusicTranscriptionFormat::Timeline => Ok("timeline"),
                MusicTranscriptionFormat::Unspecified => Err(untrusted()),
            }
        })
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let supported_output_formats = value
        .supported_output_formats
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 32))
        .collect::<Result<Vec<_>, _>>()?;
    let mut projected = json!({
        "lyricsMode": lyrics_mode,
        "supportsSeed": value.supports_seed,
        "supportsInstrumental": value.supports_instrumental,
        "supportsGeneratedScore": value.supports_generated_score,
        "scoreMode": score_mode,
        "scoreFormats": score_formats,
        "scoreConditioning": score_conditioning,
        "transcriptionParts": transcription_parts,
        "transcriptionOutputFormats": transcription_output_formats,
        "supportsRange": value.supports_range,
        "supportedOutputFormats": supported_output_formats,
    });
    if let Some(max_duration_seconds) = value.max_duration_seconds {
        if max_duration_seconds == 0 {
            return Err(untrusted());
        }
        projected["maxDurationSeconds"] = json!(max_duration_seconds);
    }
    if let Some(default_duration_seconds) = value.default_duration_seconds {
        if default_duration_seconds == 0 {
            return Err(untrusted());
        }
        projected["defaultDurationSeconds"] = json!(default_duration_seconds);
    }
    if let Some(max_score_bytes) = value.max_score_bytes {
        if max_score_bytes == 0 || max_score_bytes > 9_007_199_254_740_991 {
            return Err(untrusted());
        }
        projected["maxScoreBytes"] = json!(max_score_bytes);
    }
    Ok(projected)
}

fn project_realtime_capability_profile(
    value: RealtimeCapabilityProfile,
) -> Result<JsonValue, LocalAppOperationError> {
    if value.supported_input_codecs.len() > 32
        || value.supported_output_codecs.len() > 32
        || value.supported_turn_detections.len() > 32
        || value.supported_interaction_modes.len() > 32
    {
        return Err(untrusted());
    }
    let supported_input_codecs = value
        .supported_input_codecs
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_output_codecs = value
        .supported_output_codecs
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_turn_detections = value
        .supported_turn_detections
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    let supported_interaction_modes = value
        .supported_interaction_modes
        .into_iter()
        .map(|entry| runtime_required_text(&entry, 64))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "supportedInputCodecs": supported_input_codecs,
        "supportedOutputCodecs": supported_output_codecs,
        "supportedTurnDetections": supported_turn_detections,
        "supportedInteractionModes": supported_interaction_modes,
        "supportsAudioOutput": value.supports_audio_output,
        "supportsTextInput": value.supports_text_input,
        "supportsOwnerContextInput": value.supports_owner_context_input,
    }))
}

fn project_tool_use(
    value: ToolUseCapabilityProjection,
) -> Result<JsonValue, LocalAppOperationError> {
    let tool_kinds = value
        .supported_tool_spec_kinds
        .into_iter()
        .map(
            |kind| match ToolSpecKind::try_from(kind).map_err(|_| untrusted())? {
                ToolSpecKind::Function => Ok("function"),
                ToolSpecKind::Provider => Ok("provider"),
                ToolSpecKind::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    let choices = value
        .supported_tool_choice_modes
        .into_iter()
        .map(
            |choice| match ToolChoiceMode::try_from(choice).map_err(|_| untrusted())? {
                ToolChoiceMode::Auto => Ok("auto"),
                ToolChoiceMode::None => Ok("none"),
                ToolChoiceMode::Required => Ok("required"),
                ToolChoiceMode::Tool => Ok("tool"),
                ToolChoiceMode::Unspecified => Err(untrusted()),
            },
        )
        .collect::<Result<Vec<_>, LocalAppOperationError>>()?;
    Ok(json!({
        "supportedToolSpecKinds": tool_kinds,
        "supportedToolChoiceModes": choices,
        "supportsSingleCall": value.supports_single_call,
        "supportsMultipleCalls": value.supports_multiple_calls,
        "supportsParallelCalls": value.supports_parallel_calls,
        "supportsSync": value.supports_sync,
        "supportsStream": value.supports_stream,
        "supportsToolOnlyResponse": value.supports_tool_only_response,
        "supportsToolResultRoundTrip": value.supports_tool_result_round_trip,
        "supportsMixedTextAndToolCalls": value.supports_mixed_text_and_tool_calls,
    }))
}

fn project_implementation(
    implementation: CapabilityImplementationIdentity,
) -> Result<JsonValue, LocalAppOperationError> {
    Ok(json!({
        "implementationId": required_text_value(&implementation.implementation_id)?,
        "driverId": required_text_value(&implementation.driver_id)?,
        "driverDialect": required_text_value(&implementation.driver_dialect)?,
    }))
}

fn project_effective_state(value: i32) -> Result<&'static str, LocalAppOperationError> {
    match AiConfigEffectiveState::try_from(value).map_err(|_| untrusted())? {
        AiConfigEffectiveState::Ready => Ok("ready"),
        AiConfigEffectiveState::Missing => Ok("missing"),
        AiConfigEffectiveState::Blocked => Ok("blocked"),
        AiConfigEffectiveState::Unavailable => Ok("unavailable"),
        AiConfigEffectiveState::Unspecified => Err(untrusted()),
    }
}

pub(super) fn parse_capabilities(
    value: JsonValue,
) -> Result<Vec<AiConfigCapabilityIntent>, LocalAppOperationError> {
    let entries = value.as_array().ok_or_else(invalid_payload)?;
    let mut budget = 0usize;
    entries
        .iter()
        .map(|entry| parse_capability(entry, &mut budget))
        .collect()
}

fn parse_capability(
    value: &JsonValue,
    budget: &mut usize,
) -> Result<AiConfigCapabilityIntent, LocalAppOperationError> {
    count_node(budget, 0)?;
    let object = exact_object(
        value,
        &[
            "capabilityContract",
            "requiredFeatures",
            "defaults",
            "route",
        ],
        &["capabilityContract", "requiredFeatures", "route"],
    )?;
    let capability_contract = required_text(object.get("capabilityContract"))?;
    let required_features = object
        .get("requiredFeatures")
        .and_then(JsonValue::as_array)
        .ok_or_else(invalid_payload)?
        .iter()
        .map(|feature| required_text(Some(feature)))
        .collect::<Result<Vec<_>, _>>()?;
    let defaults = object
        .get("defaults")
        .map(|value| parse_proto_struct(value, budget, 1))
        .transpose()?;
    let route = parse_route(object.get("route").ok_or_else(invalid_payload)?)?;
    Ok(AiConfigCapabilityIntent {
        capability_contract,
        required_features,
        defaults,
        route: Some(route),
    })
}

fn parse_route(
    value: &JsonValue,
) -> Result<ai_config_capability_intent::Route, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    match object.get("oneofKind").and_then(JsonValue::as_str) {
        Some("local") => {
            exact_keys(object, &["oneofKind", "local"], &["oneofKind", "local"])?;
            exact_object(object.get("local").ok_or_else(invalid_payload)?, &[], &[])?;
            Ok(ai_config_capability_intent::Route::Local(
                AiConfigLocalIntent {},
            ))
        }
        Some("cloud") => {
            exact_keys(object, &["oneofKind", "cloud"], &["oneofKind", "cloud"])?;
            let cloud = exact_object(
                object.get("cloud").ok_or_else(invalid_payload)?,
                &["connectorRef", "target"],
                &["connectorRef", "target"],
            )?;
            let target =
                parse_cloud_model_target(cloud.get("target").ok_or_else(invalid_payload)?)?;
            Ok(ai_config_capability_intent::Route::Cloud(
                AiConfigCloudIntent {
                    connector_ref: required_text(cloud.get("connectorRef"))?,
                    target: Some(target),
                },
            ))
        }
        Some("external") => {
            exact_keys(
                object,
                &["oneofKind", "external"],
                &["oneofKind", "external"],
            )?;
            let external = exact_object(
                object.get("external").ok_or_else(invalid_payload)?,
                &["executorRef", "targetRef"],
                &["executorRef", "targetRef"],
            )?;
            Ok(ai_config_capability_intent::Route::External(
                AiConfigExternalIntent {
                    executor_ref: required_text(external.get("executorRef"))?,
                    target_ref: required_text(external.get("targetRef"))?,
                },
            ))
        }
        _ => Err(invalid_payload()),
    }
}

fn parse_proto_struct(
    value: &JsonValue,
    budget: &mut usize,
    depth: usize,
) -> Result<ProtoStruct, LocalAppOperationError> {
    count_node(budget, depth)?;
    let object = exact_object(value, &["fields"], &["fields"])?;
    let fields = object
        .get("fields")
        .and_then(JsonValue::as_object)
        .ok_or_else(invalid_payload)?;
    let mut projected = BTreeMap::new();
    for (key, entry) in fields {
        projected.insert(key.clone(), parse_proto_value(entry, budget, depth + 1)?);
    }
    Ok(ProtoStruct { fields: projected })
}

fn parse_proto_value(
    value: &JsonValue,
    budget: &mut usize,
    depth: usize,
) -> Result<ProtoValue, LocalAppOperationError> {
    count_node(budget, depth)?;
    let object = exact_object(value, &["kind"], &["kind"])?;
    let kind = object
        .get("kind")
        .and_then(JsonValue::as_object)
        .ok_or_else(invalid_payload)?;
    let oneof = kind
        .get("oneofKind")
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?;
    let value_kind = match oneof {
        "nullValue" => {
            exact_keys(
                kind,
                &["oneofKind", "nullValue"],
                &["oneofKind", "nullValue"],
            )?;
            if kind.get("nullValue").and_then(JsonValue::as_i64) != Some(0) {
                return Err(invalid_payload());
            }
            ProtoValueKind::NullValue(0)
        }
        "numberValue" => {
            exact_keys(
                kind,
                &["oneofKind", "numberValue"],
                &["oneofKind", "numberValue"],
            )?;
            ProtoValueKind::NumberValue(
                kind.get("numberValue")
                    .and_then(JsonValue::as_f64)
                    .filter(|value| value.is_finite())
                    .ok_or_else(invalid_payload)?,
            )
        }
        "stringValue" => {
            exact_keys(
                kind,
                &["oneofKind", "stringValue"],
                &["oneofKind", "stringValue"],
            )?;
            ProtoValueKind::StringValue(
                kind.get("stringValue")
                    .and_then(JsonValue::as_str)
                    .ok_or_else(invalid_payload)?
                    .to_string(),
            )
        }
        "boolValue" => {
            exact_keys(
                kind,
                &["oneofKind", "boolValue"],
                &["oneofKind", "boolValue"],
            )?;
            ProtoValueKind::BoolValue(
                kind.get("boolValue")
                    .and_then(JsonValue::as_bool)
                    .ok_or_else(invalid_payload)?,
            )
        }
        "structValue" => {
            exact_keys(
                kind,
                &["oneofKind", "structValue"],
                &["oneofKind", "structValue"],
            )?;
            ProtoValueKind::StructValue(parse_proto_struct(
                kind.get("structValue").ok_or_else(invalid_payload)?,
                budget,
                depth + 1,
            )?)
        }
        "listValue" => {
            exact_keys(
                kind,
                &["oneofKind", "listValue"],
                &["oneofKind", "listValue"],
            )?;
            let list = exact_object(
                kind.get("listValue").ok_or_else(invalid_payload)?,
                &["values"],
                &["values"],
            )?;
            let values = list
                .get("values")
                .and_then(JsonValue::as_array)
                .ok_or_else(invalid_payload)?
                .iter()
                .map(|entry| parse_proto_value(entry, budget, depth + 1))
                .collect::<Result<Vec<_>, _>>()?;
            ProtoValueKind::ListValue(ListValue { values })
        }
        _ => return Err(invalid_payload()),
    };
    Ok(ProtoValue {
        kind: Some(value_kind),
    })
}

fn project_config(config: AiConfig) -> Result<JsonValue, LocalAppOperationError> {
    let app_id = match config.owner.and_then(|owner| owner.owner) {
        Some(ai_config_owner::Owner::App(app)) if !app.app_id.trim().is_empty() => app.app_id,
        _ => return Err(untrusted()),
    };
    let capabilities = config
        .capabilities
        .into_iter()
        .map(project_capability)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "owner": {
            "owner": {
                "oneofKind": "app",
                "app": { "appId": app_id },
            },
        },
        "capabilities": capabilities,
    }))
}

pub(super) fn project_capability(
    intent: AiConfigCapabilityIntent,
) -> Result<JsonValue, LocalAppOperationError> {
    if intent.capability_contract.trim().is_empty()
        || intent
            .required_features
            .iter()
            .any(|feature| feature.trim().is_empty())
    {
        return Err(untrusted());
    }
    let route = match intent.route.ok_or_else(untrusted)? {
        ai_config_capability_intent::Route::Local(_) => {
            json!({
                "oneofKind": "local",
                "local": {},
            })
        }
        ai_config_capability_intent::Route::Cloud(cloud) => {
            let target = cloud.target.ok_or_else(untrusted)?;
            let projected = json!({
                "connectorRef": required_text_value(&cloud.connector_ref).map_err(|_| untrusted())?,
                "target": project_cloud_model_target(target)?,
            });
            json!({ "oneofKind": "cloud", "cloud": projected })
        }
        ai_config_capability_intent::Route::External(external) => {
            json!({
                "oneofKind": "external",
                "external": {
                    "executorRef": required_text_value(&external.executor_ref).map_err(|_| untrusted())?,
                    "targetRef": required_text_value(&external.target_ref).map_err(|_| untrusted())?,
                },
            })
        }
    };
    let mut projected = Map::from_iter([
        (
            "capabilityContract".to_string(),
            JsonValue::String(intent.capability_contract),
        ),
        (
            "requiredFeatures".to_string(),
            JsonValue::Array(
                intent
                    .required_features
                    .into_iter()
                    .map(JsonValue::String)
                    .collect(),
            ),
        ),
        ("route".to_string(), route),
    ]);
    if let Some(defaults) = intent.defaults {
        projected.insert("defaults".to_string(), project_proto_struct(defaults)?);
    }
    Ok(JsonValue::Object(projected))
}

fn project_proto_struct(value: ProtoStruct) -> Result<JsonValue, LocalAppOperationError> {
    let fields = value
        .fields
        .into_iter()
        .map(|(key, value)| Ok((key, project_proto_value(value)?)))
        .collect::<Result<Map<_, _>, LocalAppOperationError>>()?;
    Ok(json!({ "fields": fields }))
}

fn project_proto_value(value: ProtoValue) -> Result<JsonValue, LocalAppOperationError> {
    let kind = match value.kind.ok_or_else(untrusted)? {
        ProtoValueKind::NullValue(0) => json!({ "oneofKind": "nullValue", "nullValue": 0 }),
        ProtoValueKind::NullValue(_) => return Err(untrusted()),
        ProtoValueKind::NumberValue(value) if value.is_finite() => {
            json!({ "oneofKind": "numberValue", "numberValue": value })
        }
        ProtoValueKind::NumberValue(_) => return Err(untrusted()),
        ProtoValueKind::StringValue(value) => {
            json!({ "oneofKind": "stringValue", "stringValue": value })
        }
        ProtoValueKind::BoolValue(value) => {
            json!({ "oneofKind": "boolValue", "boolValue": value })
        }
        ProtoValueKind::StructValue(value) => {
            json!({ "oneofKind": "structValue", "structValue": project_proto_struct(value)? })
        }
        ProtoValueKind::ListValue(value) => {
            let values = value
                .values
                .into_iter()
                .map(project_proto_value)
                .collect::<Result<Vec<_>, _>>()?;
            json!({ "oneofKind": "listValue", "listValue": { "values": values } })
        }
    };
    Ok(json!({ "kind": kind }))
}

fn exact_object<'a>(
    value: &'a JsonValue,
    allowed: &[&str],
    required: &[&str],
) -> Result<&'a Map<String, JsonValue>, LocalAppOperationError> {
    let object = value.as_object().ok_or_else(invalid_payload)?;
    exact_keys(object, allowed, required)?;
    Ok(object)
}

fn exact_keys(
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

fn required_text(value: Option<&JsonValue>) -> Result<String, LocalAppOperationError> {
    let value = value
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?;
    if value.is_empty() || value.trim() != value {
        return Err(invalid_payload());
    }
    Ok(value.to_string())
}

pub(super) fn required_text_value(value: &str) -> Result<String, LocalAppOperationError> {
    if value.is_empty() || value.trim() != value {
        return Err(invalid_payload());
    }
    Ok(value.to_string())
}

fn required_bounded_text(
    value: Option<&JsonValue>,
    max_bytes: usize,
) -> Result<String, LocalAppOperationError> {
    let text = value
        .and_then(JsonValue::as_str)
        .ok_or_else(invalid_payload)?;
    if text.is_empty()
        || text.len() > max_bytes
        || text.trim() != text
        || text.chars().any(char::is_control)
    {
        return Err(invalid_payload());
    }
    Ok(text.to_string())
}

fn optional_bounded_text(
    value: Option<&JsonValue>,
    max_bytes: usize,
) -> Result<String, LocalAppOperationError> {
    let Some(value) = value else {
        return Ok(String::new());
    };
    let text = value.as_str().ok_or_else(invalid_payload)?;
    if text.len() > max_bytes
        || (!text.is_empty() && text.trim() != text)
        || text.chars().any(char::is_control)
    {
        return Err(invalid_payload());
    }
    Ok(text.to_string())
}

fn runtime_required_text(
    value: &str,
    max_bytes: usize,
) -> Result<String, LocalAppOperationError> {
    if value.is_empty()
        || value.len() > max_bytes
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err(untrusted());
    }
    Ok(value.to_string())
}

fn runtime_optional_text(
    value: &str,
    max_bytes: usize,
) -> Result<String, LocalAppOperationError> {
    if value.len() > max_bytes
        || (!value.is_empty() && value.trim() != value)
        || value.chars().any(char::is_control)
    {
        return Err(untrusted());
    }
    Ok(value.to_string())
}

fn count_node(budget: &mut usize, depth: usize) -> Result<(), LocalAppOperationError> {
    *budget = budget.saturating_add(1);
    if depth > MAX_JSON_DEPTH || *budget > MAX_JSON_NODES {
        return Err(invalid_payload());
    }
    Ok(())
}

fn invalid_payload() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::InvalidPayload, false)
}

fn untrusted() -> LocalAppOperationError {
    LocalAppOperationError::new(LocalAppReasonCode::RuntimeServiceUntrusted, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::{AiConfigAppOwner, AiConfigOwner};

    #[test]
    fn capability_profile_preserves_unknown_context_window_as_absent_never_32768() {
        let unverified_profile = CapabilityProfile {
            context_window_tokens: None,
            wire_dialect: "openai.responses".into(),
            input_roles: vec![MediaRoleCapability {
                role: MediaInputRole::Reference as i32,
                media_kind: MediaKind::Image as i32,
                min_items: 0,
                max_items: None,
                max_item_bytes: Some(10 * 1024 * 1024),
                accepted_mime_types: vec!["image/png".into(), "image/jpeg".into()],
                carrier_mode: MediaCarrierMode::ArtifactOrHttpsUrl as i32,
            }],
            silent_ignore_fields: vec!["seed".into()],
            detail: Some(capability_profile::Detail::Text(TextCapabilityProfile {
                tool_use: Some(ToolUseCapabilityProjection {
                    supported_tool_spec_kinds: vec![ToolSpecKind::Function as i32],
                    supported_tool_choice_modes: vec![
                        ToolChoiceMode::Auto as i32,
                        ToolChoiceMode::Required as i32,
                    ],
                    supports_single_call: true,
                    supports_multiple_calls: true,
                    supports_parallel_calls: true,
                    supports_sync: true,
                    supports_stream: true,
                    supports_tool_only_response: true,
                    supports_tool_result_round_trip: true,
                    supports_mixed_text_and_tool_calls: true,
                }),
                reasoning: Some(ReasoningInputCapabilities {
                    follows_model_default: true,
                    supports_disabled: true,
                    supports_required: true,
                    supports_adaptive: false,
                    efforts: vec!["low".into(), "high".into()],
                    supports_budget: true,
                    presentations: vec!["summary".into()],
                }),
                structured_output: Some(StructuredOutputCapabilityProjection {
                    json_object_sync: true,
                    json_object_stream: true,
                    strict_json_schema_sync: true,
                    strict_json_schema_stream: false,
                }),
                replay: Some(TextReplayCompatibility {
                    accepted_carriers: vec![crate::generated::TextReplayCarrierFormat {
                        kind: "example.encrypted".into(),
                        version: 1,
                        execution_modes: vec![1, 2],
                    }],
                }),
                supports_streaming: true,
                accepted_attachment_mimes: vec!["image/png".into()],
            })),
        };
        let selection = AiConfigEffectiveSelection {
            capability_contract: "text.generate".into(),
            state: AiConfigEffectiveState::Ready as i32,
            verification_state: VerificationState::Unverified as i32,
            capability_profile: Some(unverified_profile.clone()),
            ..Default::default()
        };
        let projected = project_effective_selection(selection).expect("unverified selection");
        assert_eq!(projected["verificationState"], "unverified");
        // Deleted top-level sibling fields must not exist.
        for deleted in [
            "contextWindowTokens",
            "requestCapacityFloorTokens",
            "textReplay",
            "reasoningInput",
            "structuredOutput",
        ] {
            assert!(
                projected.get(deleted).is_none(),
                "deleted sibling field {deleted} must not be projected"
            );
        }
        // Unknown context window stays absent (None), NEVER fabricated as 32768.
        let profile = &projected["capabilityProfile"];
        assert!(profile.get("contextWindowTokens").is_none());
        assert_eq!(profile["wireDialect"], "openai.responses");
        assert_eq!(profile["silentIgnoreFields"], json!(["seed"]));
        assert!(profile.get("hints").is_none());
        assert_eq!(profile["inputRoles"][0]["role"], "reference");
        assert_eq!(profile["inputRoles"][0]["mediaKind"], "image");
        assert!(profile["inputRoles"][0].get("maxItems").is_none());
        assert_eq!(
            profile["inputRoles"][0]["carrierMode"],
            "artifact_or_https_url"
        );
        assert_eq!(profile["detail"]["oneofKind"], "text");
        assert_eq!(
            profile["detail"]["text"]["replay"]["acceptedCarriers"][0],
            json!({"kind": "example.encrypted", "version": 1, "executionModes": ["sync", "stream"]})
        );
        assert_eq!(
            profile["detail"]["text"]["structuredOutput"]["strictJsonSchemaSync"],
            true
        );

        // Zero or out-of-JS-safe-range contextWindowTokens fails closed.
        for bad_tokens in [0_u64, 9_007_199_254_740_992] {
            let mut bad_profile = unverified_profile.clone();
            bad_profile.context_window_tokens = Some(bad_tokens);
            assert!(project_capability_profile(bad_profile).is_err());
        }

        // Invalid replay version fails closed.
        let mut bad_replay = unverified_profile;
        if let Some(capability_profile::Detail::Text(ref mut text)) = bad_replay.detail {
            text.replay.as_mut().unwrap().accepted_carriers[0].version = 0;
        }
        assert!(project_capability_profile(bad_replay).is_err());
    }

    #[test]
    fn live_refresh_is_scoped_to_one_cloud_connector() {
        let mut request = LocalAppAIConfigLocalOptionsRequest {
            kind: "cloud-targets".into(),
            capability_contract: "text.generate".into(),
            connector_ref: "selected".into(),
            executor_ref: String::new(),
            search: "new".into(),
            refresh_live: true,
            slot_id: None,
        };
        let list_app_ai_config_options_request::Query::CloudTargets(query) =
            build_local_options_query(&request).unwrap()
        else {
            panic!("expected cloud targets")
        };
        assert!(query.refresh_live);
        assert_eq!(query.connector_ref, "selected");
        assert_eq!(query.search, "new");
        request.kind = "cloud-connectors".into();
        request.connector_ref.clear();
        assert!(build_local_options_query(&request).is_err());
    }

    #[test]
    fn cloud_target_projects_source_and_image_capability_profile() {
        let projected = project_cloud_target(AiConfigCloudTargetProjection {
            connector_ref: "connector-1".into(),
            label: "GPT Image 1.5".into(),
            capability_contract: "image.generate".into(),
            target: Some(CloudModelTarget {
                provider: "openai".into(),
                model_id: "gpt-image-1.5".into(),
                wire_dialect: "openai.images".into(),
                target_source: CloudModelTargetSource::Catalog as i32,
                provider_binding_id: "azure-deploy-1".into(),
            }),
            supported_features: vec!["input.image".into()],
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
            capability_profile: Some(CapabilityProfile {
                context_window_tokens: None,
                wire_dialect: "openai.images".into(),
                input_roles: vec![
                    MediaRoleCapability {
                        role: MediaInputRole::Reference as i32,
                        media_kind: MediaKind::Image as i32,
                        min_items: 0,
                        max_items: Some(16),
                        max_item_bytes: Some(20 * 1024 * 1024),
                        accepted_mime_types: vec!["image/png".into()],
                        carrier_mode: MediaCarrierMode::ArtifactOnly as i32,
                    },
                    MediaRoleCapability {
                        role: MediaInputRole::Mask as i32,
                        media_kind: MediaKind::Image as i32,
                        min_items: 0,
                        max_items: Some(1),
                        max_item_bytes: Some(20 * 1024 * 1024),
                        accepted_mime_types: vec!["image/png".into()],
                        carrier_mode: MediaCarrierMode::ArtifactOnly as i32,
                    },
                ],
                silent_ignore_fields: vec!["negativePrompt".into()],
                detail: Some(capability_profile::Detail::Image(ImageCapabilityProfile {
                    supported_control_types: vec![
                        ImageControlType::Canny as i32,
                        ImageControlType::Depth as i32,
                    ],
                    supported_output_formats: vec!["png".into(), "webp".into()],
                    supported_sizes: vec!["1024x1024".into()],
                    supported_backgrounds: vec!["transparent".into()],
                    supported_aspect_ratios: vec!["1:1".into()],
                    max_n: Some(10),
                    supports_negative_prompt: false,
                    supports_seed: false,
                    supports_strength: true,
                    max_total_input_bytes: Some(64 * 1024 * 1024),
                    supported_scales: vec![2, 4],
                })),
            }),
        })
        .expect("canonical cloud target");
        assert_eq!(
            projected["target"],
            json!({
                "provider": "openai",
                "modelId": "gpt-image-1.5",
                "wireDialect": "openai.images",
                "targetSource": "catalog",
                "providerBindingId": "azure-deploy-1",
            })
        );
        assert!(projected.get("verificationState").is_none());
        assert!(projected.get("implementation").is_none());
        assert!(projected.get("providerModelTarget").is_none());
        assert!(projected["capabilityProfile"].get("contextWindowTokens").is_none());
        assert!(projected["capabilityProfile"].get("hints").is_none());
        assert_eq!(
            projected["capabilityProfile"]["detail"]["oneofKind"],
            "image"
        );
        assert_eq!(
            projected["capabilityProfile"]["detail"]["image"]["supportedBackgrounds"],
            json!(["transparent"])
        );
        assert_eq!(
            projected["capabilityProfile"]["detail"]["image"]["supportedControlTypes"],
            json!(["canny", "depth"])
        );
        assert_eq!(
            projected["capabilityProfile"]["detail"]["image"]["supportedScales"],
            json!([2, 4])
        );
        assert_eq!(
            projected["capabilityProfile"]["detail"]["image"]["maxN"],
            10
        );
        // Zero or >32 supported_scales fail closed on ImageCapabilityProfile.
        for bad_scales in [vec![2, 0], vec![2; 33]] {
            assert!(project_image_capability_profile(ImageCapabilityProfile {
                supported_scales: bad_scales,
                ..Default::default()
            })
            .is_err());
        }
    }

    #[test]
    fn cloud_connector_projects_selectable_dialects_and_fails_closed_on_invalid_entries() {
        let projected = project_cloud_connector(AiConfigCloudConnectorProjection {
            connector_ref: "connector-openai".into(),
            label: "OpenAI Official".into(),
            provider: "openai".into(),
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
            selectable_dialects: vec!["openai.images".into(), "openai.images_json".into()],
            supports_live_discovery: true,
        })
        .expect("valid cloud connector");
        assert_eq!(
            projected,
            json!({
                "connectorRef": "connector-openai",
                "label": "OpenAI Official",
                "provider": "openai",
                "state": "ready",
                "reasons": [],
                "selectableDialects": ["openai.images", "openai.images_json"],
                "supportsLiveDiscovery": true,
            })
        );
        let projected_no_discovery = project_cloud_connector(AiConfigCloudConnectorProjection {
            connector_ref: "connector-static".into(),
            label: "Static Provider".into(),
            provider: "static".into(),
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
            selectable_dialects: vec![],
            supports_live_discovery: false,
        })
        .expect("connector without live discovery");
        assert_eq!(projected_no_discovery["supportsLiveDiscovery"], false);

        for invalid in [vec!["".into()], vec![" openai.images".into()]] {
            let err = project_cloud_connector(AiConfigCloudConnectorProjection {
                connector_ref: "connector-openai".into(),
                label: "OpenAI Official".into(),
                provider: "openai".into(),
                state: AiConfigEffectiveState::Ready as i32,
                reasons: vec![],
                selectable_dialects: invalid,
                supports_live_discovery: false,
            })
            .unwrap_err();
            assert_eq!(err.reason_code(), LocalAppReasonCode::RuntimeServiceUntrusted);
        }
    }

    fn overwrite_response() -> OverwriteAppAiConfigResponse {
        OverwriteAppAiConfigResponse {
            record: None,
            committed: true,
            config: Some(AiConfig {
                owner: Some(AiConfigOwner {
                    owner: Some(ai_config_owner::Owner::App(AiConfigAppOwner {
                        app_id: "app.example".to_string(),
                    })),
                }),
                capabilities: vec![],
            }),
            revision: "r2".to_string(),
            reason_code: ReasonCode::Unspecified as i32,
        }
    }

    #[test]
    fn overwrite_acknowledgement_preserves_the_public_committed_and_conflict_shapes() {
        let response = overwrite_response();
        let config = project_config(response.config.clone().unwrap()).unwrap();
        assert_eq!(
            project_overwrite_response(response).unwrap(),
            json!({"outcome": "committed", "config": config, "revision": "r2"}),
        );
        let conflict = OverwriteAppAiConfigResponse {
            committed: false,
            reason_code: ReasonCode::AiConfigRevisionConflict as i32,
            ..overwrite_response()
        };
        assert_eq!(
            project_overwrite_response(conflict).unwrap(),
            json!({
                "outcome": "conflict", "config": config, "revision": "r2",
                "reasonCode": "AI_CONFIG_REVISION_CONFLICT",
            }),
        );
    }

    #[test]
    fn overwrite_acknowledgement_rejects_contradictory_or_incomplete_results() {
        for response in [
            OverwriteAppAiConfigResponse {
                reason_code: ReasonCode::AiConfigRevisionConflict as i32,
                ..overwrite_response()
            },
            OverwriteAppAiConfigResponse {
                config: None,
                ..overwrite_response()
            },
            OverwriteAppAiConfigResponse {
                revision: String::new(),
                ..overwrite_response()
            },
            OverwriteAppAiConfigResponse {
                committed: false,
                ..overwrite_response()
            },
        ] {
            assert!(project_overwrite_response(response).is_err());
        }
    }

    #[test]
    fn get_projects_only_routes_allowed_by_the_verified_slot_policy() {
        for (route_policy, expected) in [
            (None, json!([])),
            (Some(99), json!([])),
            (
                Some(RoutePolicyConstraint::Unspecified as i32),
                json!(["local", "cloud", "external"]),
            ),
            (
                Some(RoutePolicyConstraint::LocalOnly as i32),
                json!(["local"]),
            ),
        ] {
            let snapshot = project_get_response(GetAppAiConfigResponse {
                revision: "0".into(),
                route_policy,
                ..Default::default()
            })
            .unwrap();
            assert_eq!(snapshot["allowedRoutes"], expected);
        }
    }

    #[test]
    fn slot_id_route_policy_and_selection_enforce_wave_d1_contracts() {
        for valid in ["a", "main", "chat_1-fast", &"a".repeat(32)] {
            assert!(is_valid_slot_id(valid), "expected valid slot_id: {valid}");
        }
        for invalid in [
            "",
            "Main",
            "1slot",
            "_slot",
            "-slot",
            "has space",
            "slot.dot",
            &"a".repeat(33),
            "0_invalid_slot_id_starts_numeric",
        ] {
            assert!(!is_valid_slot_id(invalid), "expected invalid slot_id: {invalid}");
        }

        assert_eq!(
            parse_route_policy(None).unwrap(),
            RoutePolicyConstraint::Unspecified as i32
        );
        assert_eq!(
            parse_route_policy(Some("unspecified")).unwrap(),
            RoutePolicyConstraint::Unspecified as i32
        );
        assert_eq!(
            parse_route_policy(Some("local-only")).unwrap(),
            RoutePolicyConstraint::LocalOnly as i32
        );
        for invalid in ["", "cloud", "LOCAL_ONLY", "local_only"] {
            assert!(parse_route_policy(Some(invalid)).is_err(), "{invalid}");
        }

        assert!(parse_ai_config_selection(None).unwrap().is_none());
        let empty = parse_ai_config_selection(Some(json!({}))).unwrap().unwrap();
        assert_eq!(empty.slot_id, "");
        assert_eq!(empty.expected_revision, "");
        let full = parse_ai_config_selection(Some(json!({
            "slotId": "chat_1",
            "expectedRevision": "3",
            "expectedLocalLoadoutRef": "loadout-1",
            "expectedLocalLoadoutRevision": "rev-9",
        })))
        .unwrap()
        .unwrap();
        assert_eq!(full.slot_id, "chat_1");
        assert_eq!(full.expected_revision, "3");
        assert_eq!(full.expected_local_loadout_ref, "loadout-1");
        assert_eq!(full.expected_local_loadout_revision, "rev-9");
        for invalid in [
            json!({"slotId": "INVALID"}),
            json!({"configRef": "main"}),
            json!(null),
        ] {
            assert!(parse_ai_config_selection(Some(invalid)).is_err());
        }

        assert_eq!(parse_config_query(None).unwrap().slot_id, None);
        assert_eq!(
            parse_config_query(Some(json!({"slotId": "voice_slot", "includeRecords": true})))
                .unwrap()
                .slot_id
                .as_deref(),
            Some("voice_slot")
        );
        for invalid in [
            json!({"slotId": ""}),
            json!({"slotId": "BadSlot"}),
            json!({"configRef": "main"}),
        ] {
            assert!(parse_config_query(Some(invalid)).is_err());
        }

        assert_eq!(
            record_projection(crate::generated::AppAiConfigRecord {
                slot_id: "main".into(),
                revision: "4".into(),
            })
            .unwrap(),
            json!({"slotId": "main", "revision": "4"})
        );
        assert!(record_projection(crate::generated::AppAiConfigRecord {
            slot_id: "BAD".into(),
            revision: "4".into(),
        })
        .is_err());
        assert!(record_projection(crate::generated::AppAiConfigRecord {
            slot_id: "main".into(),
            revision: " ".into(),
        })
        .is_err());

        let preset_query = build_local_options_query(&LocalAppAIConfigLocalOptionsRequest {
            kind: "preset-voices".into(),
            capability_contract: String::new(),
            connector_ref: String::new(),
            executor_ref: String::new(),
            search: String::new(),
            refresh_live: false,
            slot_id: Some("narrator".into()),
        })
        .unwrap();
        let list_app_ai_config_options_request::Query::PresetVoices(preset) = preset_query else {
            panic!("expected preset voices query");
        };
        assert_eq!(preset.slot_id.as_deref(), Some("narrator"));
        assert!(build_local_options_query(&LocalAppAIConfigLocalOptionsRequest {
            kind: "preset-voices".into(),
            capability_contract: String::new(),
            connector_ref: String::new(),
            executor_ref: String::new(),
            search: String::new(),
            refresh_live: false,
            slot_id: Some("INVALID".into()),
        })
        .is_err());
        assert!(build_local_options_query(&LocalAppAIConfigLocalOptionsRequest {
            kind: "local-loadouts".into(),
            capability_contract: "text.generate".into(),
            connector_ref: String::new(),
            executor_ref: String::new(),
            search: String::new(),
            refresh_live: false,
            slot_id: Some("main".into()),
        })
        .is_err());
    }

    #[test]
    fn seed_and_delete_slot_contracts_validate_inputs_and_project_results() {
        let slots = parse_seed_slots(json!([
            {
                "slotId": "main",
                "capabilityContracts": ["text.generate", "audio.synthesize"],
                "routePolicy": "local-only",
            },
            {
                "slotId": "draft_slot",
                "capabilityContracts": ["text.generate"],
            },
        ]))
        .unwrap();
        assert_eq!(slots.len(), 2);
        assert_eq!(slots[0].slot_id, "main");
        assert_eq!(slots[0].route_policy, RoutePolicyConstraint::LocalOnly as i32);
        assert_eq!(slots[1].route_policy, RoutePolicyConstraint::Unspecified as i32);

        for invalid in [
            json!({}),
            json!([]),
            json!([{"slotId": "", "capabilityContracts": ["text.generate"]}]),
            json!([{"slotId": "Bad", "capabilityContracts": ["text.generate"]}]),
            json!([{"slotId": "main", "capabilityContracts": []}]),
            json!([{"slotId": "main", "capabilityContracts": [""]}]),
            json!([{"slotId": "main", "capabilityContracts": ["text.generate"], "routePolicy": "cloud"}]),
            json!([{"slotId": "main", "capabilityContracts": ["text.generate"], "extra": true}]),
        ] {
            assert!(parse_seed_slots(invalid).is_err());
        }

        assert_eq!(
            project_seed_response(SeedAppAiConfigFromAccountDefaultResponse {
                seeded_slots: vec!["main".into()],
                missing_slots: vec!["draft_slot".into()],
            })
            .unwrap(),
            json!({"seededSlots": ["main"], "missingSlots": ["draft_slot"]})
        );
        assert!(project_seed_response(SeedAppAiConfigFromAccountDefaultResponse {
            seeded_slots: vec!["INVALID".into()],
            missing_slots: vec![],
        })
        .is_err());
        assert!(project_seed_response(SeedAppAiConfigFromAccountDefaultResponse {
            seeded_slots: vec![],
            missing_slots: vec!["".into()],
        })
        .is_err());

        assert!(validate_delete_slot_request(&LocalAppAIConfigDeleteSlotRequest {
            slot_id: "draft_slot".into(),
            expected_revision: "12".into(),
        })
        .is_ok());
        assert!(validate_delete_slot_request(&LocalAppAIConfigDeleteSlotRequest {
            slot_id: "draft_slot".into(),
            expected_revision: "0".into(),
        })
        .is_ok());
        for (slot_id, expected_revision) in [
            ("", "1"),
            ("INVALID", "1"),
            ("draft_slot", ""),
            ("draft_slot", "01"),
            ("draft_slot", "-1"),
            ("draft_slot", "r2"),
        ] {
            assert!(
                validate_delete_slot_request(&LocalAppAIConfigDeleteSlotRequest {
                    slot_id: slot_id.into(),
                    expected_revision: expected_revision.into(),
                })
                .is_err(),
                "{slot_id}:{expected_revision}"
            );
        }

        assert_eq!(
            project_delete_slot_response(DeleteAppAiConfigSlotResponse {
                deleted: true,
                revision: "5".into(),
                reason_code: ReasonCode::Unspecified as i32,
            })
            .unwrap(),
            json!({"outcome": "deleted", "revision": "5"})
        );
        assert_eq!(
            project_delete_slot_response(DeleteAppAiConfigSlotResponse {
                deleted: false,
                revision: "6".into(),
                reason_code: ReasonCode::AiConfigRevisionConflict as i32,
            })
            .unwrap(),
            json!({
                "outcome": "conflict",
                "revision": "6",
                "reasonCode": "AI_CONFIG_REVISION_CONFLICT",
            })
        );
        for invalid in [
            DeleteAppAiConfigSlotResponse {
                deleted: true,
                revision: "5".into(),
                reason_code: ReasonCode::AiConfigRevisionConflict as i32,
            },
            DeleteAppAiConfigSlotResponse {
                deleted: false,
                revision: "5".into(),
                reason_code: ReasonCode::Unspecified as i32,
            },
            DeleteAppAiConfigSlotResponse {
                deleted: true,
                revision: " ".into(),
                reason_code: ReasonCode::Unspecified as i32,
            },
        ] {
            assert!(project_delete_slot_response(invalid).is_err());
        }
    }

    #[test]
    fn capability_round_trip_preserves_local_and_canonical_cloud_target_intent() {
        let source = json!([
            {
                "capabilityContract": "text.generate",
                "requiredFeatures": ["input.image"],
                "defaults": {
                    "fields": {
                        "temperature": {
                            "kind": { "oneofKind": "numberValue", "numberValue": 0.7 }
                        }
                    }
                },
                "route": {
                    "oneofKind": "local",
                    "local": {}
                }
            },
            {
                "capabilityContract": "image.generate",
                "requiredFeatures": [],
                "route": {
                    "oneofKind": "cloud",
                    "cloud": {
                        "connectorRef": "connector-dashscope",
                        "target": {
                            "provider": "dashscope",
                            "modelId": "wan2.6-image",
                            "wireDialect": "dashscope.image",
                            "targetSource": "direct"
                        }
                    }
                }
            }
        ]);
        let capabilities = parse_capabilities(source.clone()).unwrap();
        let projected = project_config(AiConfig {
            owner: Some(AiConfigOwner {
                owner: Some(ai_config_owner::Owner::App(AiConfigAppOwner {
                    app_id: "app.example".to_string(),
                })),
            }),
            capabilities,
        })
        .unwrap();
        assert_eq!(projected["capabilities"], source);
        assert_eq!(projected["owner"]["owner"]["app"]["appId"], "app.example");

        // Retired cloud intent keys are strictly rejected.
        let retired = json!([{
            "capabilityContract": "image.generate",
            "requiredFeatures": [],
            "route": {
                "oneofKind": "cloud",
                "cloud": {
                    "connectorRef": "connector-dashscope",
                    "implementation": {
                        "implementationId": "dashscope.image",
                        "driverId": "dashscope",
                        "driverDialect": "v1"
                    },
                    "providerModelTarget": { "fields": {} }
                }
            }
        }]);
        assert!(parse_capabilities(retired).is_err());
    }

    #[test]
    fn local_loadout_option_projects_verification_state_and_capability_profile() {
        let projected = project_local_resource(AiConfigLocalResourceProjection {
            loadout_ref: "loadout-text".to_string(),
            label: "Gemma 4".to_string(),
            capability_contract: "text.generate".to_string(),
            implementation: Some(CapabilityImplementationIdentity {
                implementation_id: "gemma4".to_string(),
                driver_id: "nimi.local".to_string(),
                driver_dialect: "mlx".to_string(),
            }),
            implementation_supported_features: vec!["input.image".to_string()],
            configured_features: vec!["input.image".to_string()],
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
            verification_state: VerificationState::Verified as i32,
            capability_profile: Some(CapabilityProfile {
                context_window_tokens: Some(131072),
                wire_dialect: "local.mlx".into(),
                input_roles: vec![],
                silent_ignore_fields: vec![],
                detail: None,
            }),
        })
        .unwrap();
        assert_eq!(projected["loadoutRef"], "loadout-text");
        assert_eq!(projected["label"], "Gemma 4");
        assert_eq!(projected["state"], "ready");
        assert_eq!(projected["verificationState"], "verified");
        assert_eq!(
            projected["capabilityProfile"]["contextWindowTokens"],
            131072
        );
        assert_eq!(
            projected["implementationSupportedFeatures"],
            json!(["input.image"])
        );
        assert_eq!(projected["configuredFeatures"], json!(["input.image"]));
        assert!(projected.get("textBehaviors").is_none());
    }

    #[test]
    fn app_preset_voice_option_projects_only_safe_selection_fields() {
        let projected = project_preset_voice(AppAiConfigPresetVoiceOption {
            voice_id: "serena".to_string(),
            name: "Serena".to_string(),
            supported_langs: vec!["en".to_string(), "zh".to_string()],
        })
        .unwrap();
        assert_eq!(
            projected,
            json!({
                "voiceId": "serena",
                "name": "Serena",
                "supportedLangs": ["en", "zh"],
            })
        );
    }

    #[test]
    fn capability_input_rejects_owner_injection() {
        let error = parse_capabilities(json!([{
            "capabilityContract": "text.generate",
            "requiredFeatures": [],
            "route": { "oneofKind": "local", "local": {} },
            "owner": { "appId": "forged" }
        }]))
        .unwrap_err();
        assert_eq!(error.reason_code(), LocalAppReasonCode::InvalidPayload);
    }

    #[test]
    fn capability_round_trip_preserves_external_intent_and_rejects_extra_keys() {
        let source = json!([
            {
                "capabilityContract": "image.generate",
                "requiredFeatures": ["input.image"],
                "route": {
                    "oneofKind": "external",
                    "external": {
                        "executorRef": "exec-comfy-local",
                        "targetRef": "target-sdxl"
                    }
                }
            }
        ]);
        let capabilities = parse_capabilities(source.clone()).unwrap();
        let projected = project_config(AiConfig {
            owner: Some(AiConfigOwner {
                owner: Some(ai_config_owner::Owner::App(AiConfigAppOwner {
                    app_id: "app.example".to_string(),
                })),
            }),
            capabilities,
        })
        .unwrap();
        assert_eq!(projected["capabilities"], source);

        for invalid in [
            json!([{
                "capabilityContract": "image.generate",
                "requiredFeatures": [],
                "route": {
                    "oneofKind": "external",
                    "external": {
                        "executorRef": "exec-1",
                        "targetRef": "target-1",
                        "baseUrl": "http://127.0.0.1:8188"
                    }
                }
            }]),
            json!([{
                "capabilityContract": "image.generate",
                "requiredFeatures": [],
                "route": {
                    "oneofKind": "external",
                    "external": {
                        "executorRef": "",
                        "targetRef": "target-1"
                    }
                }
            }]),
        ] {
            let error = parse_capabilities(invalid).unwrap_err();
            assert_eq!(error.reason_code(), LocalAppReasonCode::InvalidPayload);
        }
    }

    #[test]
    fn external_executor_target_and_effective_selection_project_safe_fields_only() {
        let executor = AiConfigExternalExecutorProjection {
            executor_ref: "exec-ollama-1".into(),
            display_name: "Local Ollama".into(),
            adapter_kind: ExternalExecutorAdapterKind::Ollama as i32,
            locality: ExternalExecutorLocality::SameHost as i32,
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
        };
        let target = AiConfigExternalTargetProjection {
            executor_ref: "exec-ollama-1".into(),
            target_ref: "qwen3:8b".into(),
            display_name: "Qwen 3 8B".into(),
            capability_contract: "text.generate".into(),
            adapter_kind: ExternalExecutorAdapterKind::Ollama as i32,
            locality: ExternalExecutorLocality::SameHost as i32,
            supported_features: vec![],
            state: AiConfigEffectiveState::Ready as i32,
            reasons: vec![],
            content_sha256: "sha256:abc123".into(),
            model_name: "qwen3:8b".into(),
            context_length: Some(32768),
            embedding_dimensions: None,
            verification_state: VerificationState::Unverified as i32,
            capability_profile: None,
        };
        let projected_executor = project_external_executor(executor.clone()).unwrap();
        assert_eq!(
            projected_executor,
            json!({
                "executorRef": "exec-ollama-1",
                "displayName": "Local Ollama",
                "adapterKind": "ollama",
                "locality": "same_host",
                "state": "ready",
                "reasons": [],
            })
        );
        let projected_target = project_external_target(target.clone()).unwrap();
        assert_eq!(
            projected_target,
            json!({
                "executorRef": "exec-ollama-1",
                "targetRef": "qwen3:8b",
                "displayName": "Qwen 3 8B",
                "capabilityContract": "text.generate",
                "adapterKind": "ollama",
                "locality": "same_host",
                "supportedFeatures": [],
                "state": "ready",
                "reasons": [],
                "contentSha256": "sha256:abc123",
                "modelName": "qwen3:8b",
                "contextLength": 32768,
                "verificationState": "unverified",
            })
        );
        assert!(projected_target.get("embeddingDimensions").is_none());
        assert!(projected_target.get("textBehaviors").is_none());

        let selection = project_effective_selection(AiConfigEffectiveSelection {
            capability_contract: "text.generate".into(),
            state: AiConfigEffectiveState::Ready as i32,
            resource: Some(ai_config_effective_selection::Resource::External(
                crate::generated::AiConfigExternalResourceProjection {
                    executor: Some(executor.clone()),
                    target: Some(target.clone()),
                },
            )),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(selection["resource"]["oneofKind"], "external");
        assert_eq!(selection["resource"]["external"]["executor"], projected_executor);
        assert_eq!(selection["resource"]["external"]["target"], projected_target);

        let mut bad_adapter = executor.clone();
        bad_adapter.adapter_kind = ExternalExecutorAdapterKind::Unspecified as i32;
        assert!(project_external_executor(bad_adapter).is_err());

        let mut bad_locality = executor;
        bad_locality.locality = ExternalExecutorLocality::Unspecified as i32;
        assert!(project_external_executor(bad_locality).is_err());

        let mut bad_context = target;
        bad_context.context_length = Some(0);
        assert!(project_external_target(bad_context).is_err());
    }

    #[test]
    fn capability_profile_projects_all_detail_variants() {
        // Video detail
        let video_profile = CapabilityProfile {
            context_window_tokens: None,
            wire_dialect: "dashscope.video".into(),
            input_roles: vec![],
            silent_ignore_fields: vec![],
            detail: Some(capability_profile::Detail::Video(VideoCapabilityProfile {
                supported_modes: vec!["t2v".into(), "i2v".into()],
                supported_resolutions: vec!["720p".into(), "1080p".into()],
                supported_aspect_ratios: vec!["16:9".into(), "9:16".into()],
                supported_duration_seconds: vec![5, 10],
                supports_generate_audio: true,
                supports_return_last_frame: true,
                supports_negative_prompt: false,
                supports_seed: true,
                max_total_input_bytes: Some(128 * 1024 * 1024),
                supported_scales: vec![2, 4],
            })),
        };
        let projected_video = project_capability_profile(video_profile.clone()).expect("video");
        assert_eq!(
            projected_video["detail"],
            json!({
                "oneofKind": "video",
                "video": {
                    "supportedModes": ["t2v", "i2v"],
                    "supportedResolutions": ["720p", "1080p"],
                    "supportedAspectRatios": ["16:9", "9:16"],
                    "supportedDurationSeconds": [5, 10],
                    "supportsGenerateAudio": true,
                    "supportsReturnLastFrame": true,
                    "supportsNegativePrompt": false,
                    "supportsSeed": true,
                    "maxTotalInputBytes": 128 * 1024 * 1024,
                    "supportedScales": [2, 4],
                },
            })
        );
        // Zero duration, zero/overflow scales, or zero/overflow maxTotalInputBytes fail closed.
        let mut bad_video_dur = video_profile.clone();
        if let Some(capability_profile::Detail::Video(ref mut v)) = bad_video_dur.detail {
            v.supported_duration_seconds = vec![5, 0];
        }
        assert!(project_capability_profile(bad_video_dur).is_err());
        for bad_scales in [vec![2, 0], vec![2; 33]] {
            let mut bad_video_scales = video_profile.clone();
            if let Some(capability_profile::Detail::Video(ref mut v)) = bad_video_scales.detail {
                v.supported_scales = bad_scales;
            }
            assert!(project_capability_profile(bad_video_scales).is_err());
        }
        for bad_bytes in [0_u64, 9_007_199_254_740_992] {
            let mut bad_video_bytes = video_profile.clone();
            if let Some(capability_profile::Detail::Video(ref mut v)) = bad_video_bytes.detail {
                v.max_total_input_bytes = Some(bad_bytes);
            }
            assert!(project_capability_profile(bad_video_bytes).is_err());
        }

        // Embed detail: unknown outputDimension stays omitted; explicit 0 fails closed.
        let embed_unknown_profile = CapabilityProfile {
            context_window_tokens: None,
            wire_dialect: "openai.embeddings".into(),
            input_roles: vec![],
            silent_ignore_fields: vec![],
            detail: Some(capability_profile::Detail::Embed(EmbedCapabilityProfile {
                output_dimension: None,
                supports_custom_dimensions: true,
                supported_purposes: vec!["query".into(), "document".into()],
                max_batch_size: Some(64),
            })),
        };
        let projected_embed = project_capability_profile(embed_unknown_profile.clone()).expect("embed");
        assert_eq!(projected_embed["detail"]["oneofKind"], "embed");
        assert!(projected_embed["detail"]["embed"].get("outputDimension").is_none());
        assert_eq!(
            projected_embed["detail"]["embed"],
            json!({
                "supportsCustomDimensions": true,
                "supportedPurposes": ["query", "document"],
                "maxBatchSize": 64,
            })
        );
        let mut bad_embed_dim = embed_unknown_profile.clone();
        if let Some(capability_profile::Detail::Embed(ref mut e)) = bad_embed_dim.detail {
            e.output_dimension = Some(0);
        }
        assert!(project_capability_profile(bad_embed_dim).is_err());
        let mut bad_embed_batch = embed_unknown_profile;
        if let Some(capability_profile::Detail::Embed(ref mut e)) = bad_embed_batch.detail {
            e.max_batch_size = Some(0);
        }
        assert!(project_capability_profile(bad_embed_batch).is_err());

        // Speech detail
        let speech_profile = CapabilityProfile {
            context_window_tokens: None,
            wire_dialect: "audiocpp.cli".into(),
            input_roles: vec![],
            silent_ignore_fields: vec![],
            detail: Some(capability_profile::Detail::Speech(SpeechCapabilityProfile {
                supported_audio_formats: vec!["wav".into(), "mp3".into()],
                supported_languages: vec!["en".into(), "zh".into()],
                supports_native_streaming: true,
                supports_language_selection: true,
                supports_timestamps: true,
                supports_diarization: false,
                supports_voice_cloning: true,
                supported_voice_ref_kinds: vec![
                    VoiceReferenceKind::Preset as i32,
                    VoiceReferenceKind::VoiceAsset as i32,
                    VoiceReferenceKind::ProviderVoiceRef as i32,
                ],
                max_reference_bytes: Some(16 * 1024 * 1024),
                max_reference_duration_seconds: Some(30),
                reference_text_mode: CapabilityFieldMode::Optional as i32,
                min_semitone_shift: Some(-12),
                max_semitone_shift: Some(12),
                max_source_duration_seconds: Some(600),
                supports_semitone_shift: true,
                supports_range: true,
            })),
        };
        let projected_speech = project_capability_profile(speech_profile.clone()).expect("speech");
        assert_eq!(
            projected_speech["detail"],
            json!({
                "oneofKind": "speech",
                "speech": {
                    "supportedAudioFormats": ["wav", "mp3"],
                    "supportedLanguages": ["en", "zh"],
                    "supportsNativeStreaming": true,
                    "supportsLanguageSelection": true,
                    "supportsTimestamps": true,
                    "supportsDiarization": false,
                    "supportsVoiceCloning": true,
                    "supportedVoiceRefKinds": ["preset", "voice_asset", "provider_voice_ref"],
                    "maxReferenceBytes": 16 * 1024 * 1024,
                    "maxReferenceDurationSeconds": 30,
                    "referenceTextMode": "optional",
                    "minSemitoneShift": -12,
                    "maxSemitoneShift": 12,
                    "maxSourceDurationSeconds": 600,
                    "supportsSemitoneShift": true,
                    "supportsRange": true,
                },
            })
        );
        // Unspecified reference_text_mode omits key; plain booleans always emit even when false.
        let mut speech_minimal = speech_profile.clone();
        if let Some(capability_profile::Detail::Speech(ref mut s)) = speech_minimal.detail {
            s.reference_text_mode = CapabilityFieldMode::Unspecified as i32;
            s.supports_semitone_shift = false;
            s.supports_range = false;
        }
        let projected_speech_minimal =
            project_capability_profile(speech_minimal).expect("minimal speech");
        assert!(projected_speech_minimal["detail"]["speech"]
            .get("referenceTextMode")
            .is_none());
        assert_eq!(
            projected_speech_minimal["detail"]["speech"]["supportsSemitoneShift"],
            false
        );
        assert_eq!(
            projected_speech_minimal["detail"]["speech"]["supportsRange"],
            false
        );

        let mut bad_speech_bytes = speech_profile.clone();
        if let Some(capability_profile::Detail::Speech(ref mut s)) = bad_speech_bytes.detail {
            s.max_reference_bytes = Some(0);
        }
        assert!(project_capability_profile(bad_speech_bytes).is_err());
        let mut bad_speech_dur = speech_profile.clone();
        if let Some(capability_profile::Detail::Speech(ref mut s)) = bad_speech_dur.detail {
            s.max_reference_duration_seconds = Some(0);
        }
        assert!(project_capability_profile(bad_speech_dur).is_err());
        for bad_voice_kind in [VoiceReferenceKind::Unspecified as i32, 99] {
            let mut bad_speech_kind = speech_profile.clone();
            if let Some(capability_profile::Detail::Speech(ref mut s)) = bad_speech_kind.detail {
                s.supported_voice_ref_kinds = vec![bad_voice_kind];
            }
            assert!(project_capability_profile(bad_speech_kind).is_err());
        }
        let mut bad_speech_mode = speech_profile.clone();
        if let Some(capability_profile::Detail::Speech(ref mut s)) = bad_speech_mode.detail {
            s.reference_text_mode = 99;
        }
        assert!(project_capability_profile(bad_speech_mode).is_err());
        let mut bad_speech_shift = speech_profile.clone();
        if let Some(capability_profile::Detail::Speech(ref mut s)) = bad_speech_shift.detail {
            s.min_semitone_shift = Some(6);
            s.max_semitone_shift = Some(-6);
        }
        assert!(project_capability_profile(bad_speech_shift).is_err());
        let mut bad_speech_source_dur = speech_profile;
        if let Some(capability_profile::Detail::Speech(ref mut s)) = bad_speech_source_dur.detail {
            s.max_source_duration_seconds = Some(0);
        }
        assert!(project_capability_profile(bad_speech_source_dur).is_err());

        // Music detail
        let music_profile = CapabilityProfile {
            context_window_tokens: None,
            wire_dialect: "audiocpp.cli".into(),
            input_roles: vec![],
            silent_ignore_fields: vec![],
            detail: Some(capability_profile::Detail::Music(MusicCapabilityProfile {
                lyrics_mode: CapabilityFieldMode::Optional as i32,
                max_duration_seconds: Some(240),
                default_duration_seconds: Some(60),
                supports_seed: true,
                supports_instrumental: true,
                supports_generated_score: true,
                score_mode: CapabilityFieldMode::Required as i32,
                score_formats: vec![MusicScoreFormat::Abc as i32, MusicScoreFormat::Midi as i32],
                score_conditioning: vec![
                    MusicScoreConditioning::MelodyOnly as i32,
                    MusicScoreConditioning::MelodyAndHarmony as i32,
                ],
                max_score_bytes: Some(1_048_576),
                transcription_parts: vec![
                    MusicTranscriptionPart::VocalMelody as i32,
                    MusicTranscriptionPart::LeadSheet as i32,
                    MusicTranscriptionPart::FullArrangement as i32,
                    MusicTranscriptionPart::NoteEvents as i32,
                ],
                transcription_output_formats: vec![
                    MusicTranscriptionFormat::Abc as i32,
                    MusicTranscriptionFormat::Midi as i32,
                    MusicTranscriptionFormat::Timeline as i32,
                ],
                supports_range: true,
                supported_output_formats: vec!["wav".into(), "mp3".into()],
            })),
        };
        let projected_music = project_capability_profile(music_profile.clone()).expect("music");
        assert_eq!(
            projected_music["detail"],
            json!({
                "oneofKind": "music",
                "music": {
                    "lyricsMode": "optional",
                    "maxDurationSeconds": 240,
                    "defaultDurationSeconds": 60,
                    "supportsSeed": true,
                    "supportsInstrumental": true,
                    "supportsGeneratedScore": true,
                    "scoreMode": "required",
                    "scoreFormats": ["abc", "midi"],
                    "scoreConditioning": ["melody-only", "melody-and-harmony"],
                    "maxScoreBytes": 1_048_576,
                    "transcriptionParts": ["vocal-melody", "lead-sheet", "full-arrangement", "note-events"],
                    "transcriptionOutputFormats": ["abc", "midi", "timeline"],
                    "supportsRange": true,
                    "supportedOutputFormats": ["wav", "mp3"],
                },
            })
        );
        // Unspecified lyrics_mode / score_mode project as empty string.
        let mut music_unspecified_modes = music_profile.clone();
        if let Some(capability_profile::Detail::Music(ref mut m)) = music_unspecified_modes.detail {
            m.lyrics_mode = CapabilityFieldMode::Unspecified as i32;
            m.score_mode = CapabilityFieldMode::Unsupported as i32;
        }
        let projected_unspecified =
            project_capability_profile(music_unspecified_modes).expect("music unspecified");
        assert_eq!(projected_unspecified["detail"]["music"]["lyricsMode"], "");
        assert_eq!(
            projected_unspecified["detail"]["music"]["scoreMode"],
            "unsupported"
        );

        let mut bad_music_lyrics = music_profile.clone();
        if let Some(capability_profile::Detail::Music(ref mut m)) = bad_music_lyrics.detail {
            m.lyrics_mode = 99;
        }
        assert!(project_capability_profile(bad_music_lyrics).is_err());
        let mut bad_music_score_mode = music_profile.clone();
        if let Some(capability_profile::Detail::Music(ref mut m)) = bad_music_score_mode.detail {
            m.score_mode = 99;
        }
        assert!(project_capability_profile(bad_music_score_mode).is_err());
        let mut bad_music_duration = music_profile.clone();
        if let Some(capability_profile::Detail::Music(ref mut m)) = bad_music_duration.detail {
            m.max_duration_seconds = Some(0);
        }
        assert!(project_capability_profile(bad_music_duration).is_err());
        let mut bad_music_score_bytes = music_profile.clone();
        if let Some(capability_profile::Detail::Music(ref mut m)) = bad_music_score_bytes.detail {
            m.max_score_bytes = Some(0);
        }
        assert!(project_capability_profile(bad_music_score_bytes).is_err());
        for bad_val in [0, 99] {
            let mut bad_fmt = music_profile.clone();
            if let Some(capability_profile::Detail::Music(ref mut m)) = bad_fmt.detail {
                m.score_formats = vec![bad_val];
            }
            assert!(project_capability_profile(bad_fmt).is_err());

            let mut bad_cond = music_profile.clone();
            if let Some(capability_profile::Detail::Music(ref mut m)) = bad_cond.detail {
                m.score_conditioning = vec![bad_val];
            }
            assert!(project_capability_profile(bad_cond).is_err());

            let mut bad_part = music_profile.clone();
            if let Some(capability_profile::Detail::Music(ref mut m)) = bad_part.detail {
                m.transcription_parts = vec![bad_val];
            }
            assert!(project_capability_profile(bad_part).is_err());

            let mut bad_out = music_profile.clone();
            if let Some(capability_profile::Detail::Music(ref mut m)) = bad_out.detail {
                m.transcription_output_formats = vec![bad_val];
            }
            assert!(project_capability_profile(bad_out).is_err());
        }

        // Realtime detail
        let realtime_profile = CapabilityProfile {
            context_window_tokens: Some(128_000),
            wire_dialect: "openai.realtime_ws".into(),
            input_roles: vec![],
            silent_ignore_fields: vec![],
            detail: Some(capability_profile::Detail::Realtime(RealtimeCapabilityProfile {
                supported_input_codecs: vec!["pcm_s16le".into(), "g711_ulaw".into()],
                supported_output_codecs: vec!["pcm_s16le".into()],
                supported_turn_detections: vec!["server_vad".into(), "manual".into()],
                supported_interaction_modes: vec!["continuous".into(), "push_to_talk".into()],
                supports_audio_output: true,
                supports_text_input: true,
                supports_owner_context_input: true,
            })),
        };
        let projected_realtime =
            project_capability_profile(realtime_profile.clone()).expect("realtime");
        assert_eq!(projected_realtime["contextWindowTokens"], 128_000);
        assert_eq!(
            projected_realtime["detail"],
            json!({
                "oneofKind": "realtime",
                "realtime": {
                    "supportedInputCodecs": ["pcm_s16le", "g711_ulaw"],
                    "supportedOutputCodecs": ["pcm_s16le"],
                    "supportedTurnDetections": ["server_vad", "manual"],
                    "supportedInteractionModes": ["continuous", "push_to_talk"],
                    "supportsAudioOutput": true,
                    "supportsTextInput": true,
                    "supportsOwnerContextInput": true,
                },
            })
        );
        let mut bad_realtime_empty = realtime_profile;
        if let Some(capability_profile::Detail::Realtime(ref mut r)) = bad_realtime_empty.detail {
            r.supported_input_codecs = vec!["   ".into()];
        }
        assert!(project_capability_profile(bad_realtime_empty).is_err());
    }
}
